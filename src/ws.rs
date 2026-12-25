//! 终端 ws 泵:浏览器 ↔ pty(local shell 或 ssh;含容器 exec / tmux 会话变体)。
//! 经验移植(见平台 term.py 踩坑):
//! - 密码注入用 SSH_ASKPASS(单层 pty;sshpass 会再造一层 pty,resize 断链)
//! - portable-pty 的 resize 跨平台(Unix 内部 TIOCSWINSZ+控制终端已正确设置;Windows ConPTY)
//! - 带远端命令必须 -tt,否则 tmux 报 not a terminal
//! - openpty 兜底 80x24,首个 resize 消息覆盖

use crate::targets::{Entry, Registry};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::response::IntoResponse;
use futures_util::{SinkExt, StreamExt};
use portable_pty::CommandBuilder;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Deserialize)]
pub struct WsQuery {
    pub target: String,
    #[serde(default)]
    pub ctn: String,
    #[serde(default)]
    pub engine: String,
    #[serde(default)]
    pub session: String,
}

fn shq(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

pub fn askpass_path() -> std::path::PathBuf {
    use std::io::Write;
    let p = crate::exec::cm_dir().join("askpass.sh");
    if !p.exists() {
        let mut f = std::fs::File::create(&p).unwrap();
        let _ = write!(f, "#!/bin/sh\necho \"$TERM_GATEWAY_PASS\"\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o700));
        }
    }
    p
}

/// 容器内要跑的命令:无 session=登录 shell,有 session=attach-or-create tmux
/// tmux 引导串:开鼠标+开 OSC52 剪贴板直通。terminfo 的 xterm-256color 多数发行版没有
/// Ms 能力,tmux 会认为外层终端不支持剪贴板而静默不发 OSC52——显式补 terminal-overrides
/// 才能让 tmux 侧复制直达浏览器剪贴板。mouse on 的意义:全屏 TUI(claude 等)自己开鼠标时
/// tmux 透传滚轮,claude 自滚对话输入框不动;注意窗口尺寸异常会致 claude 记
/// fullscreenAutoDisabled 永久退回内联无鼠标(2026-12-18 踩过,清 ~/.claude.json 该键恢复)。
/// 时序:会话创建时拷贝当时 global 快照,若 set -g 跑在 server 起来之前(首连)会静默失败,
/// 该会话就永远错过——故先 new -Ad 幂等保活(存在则不动/不存在则后台建),
/// 再 set -t 定向补会话级,最后 new -A 正常 attach。
/// kid: 本连接唯一标记,容器内最终滞留进程的 environ 带 KEEPER_ID=kid,ws 断开时据此
/// 精确杀掉本连接泄在容器里的进程,不伤其他连接。docker exec 无"断开即杀"语义,
/// pts master 由 shim 持有不关,滞留进程等 stdin EOF 永等不到:死锁永生,必须主动杀。
/// 【绝不 export】:tmux server 由第一个 client fork 而来、整份继承 environ(2026-12-25
/// 实测 /proc/$(pidof tmux)/environ 带 client 的变量),export 了清理会把 server 一起杀、
/// 保活全毁。故 KEEPER_ID 只用 `exec env KEEPER_ID=...` 挂在最后那个 exec 替换后的
/// 进程上(tmux client / 登录 shell)——server 由前面不带 kid 的 new -Ad 创建,干净。
fn ctn_inner(session: &str, kid: &str) -> String {
    if session.is_empty() {
        format!("[ -e /bin/bash ] && exec env KEEPER_ID={kid} /bin/bash || exec env KEEPER_ID={kid} /bin/sh")
    } else {
        let s = shq(session);
        format!("tmux new -Ad -s {s} 2>/dev/null; tmux set -g set-clipboard on 2>/dev/null; tmux set -as terminal-overrides ',*:Ms=\\E]52;c;%s\\007' 2>/dev/null; tmux set -t {s} mouse on 2>/dev/null; tmux set -t {s} -w window-size latest 2>/dev/null; exec env KEEPER_ID={kid} tmux new -A -s {s}")
    }
}

/// 容器 exec 整命令(引擎探测:CLI 在+daemon 活+容器确属 docker 才走 docker,否则 podman。
/// 只查 CLI 会闪 "Cannot connect to the Docker daemon";不查归属会闪 "Error response from
/// daemon: No such container"——试错 fallback 的报错直打 pty,顶部留一行红字但仍进入)
fn ctn_exec(ctn: &str, engine: &str, session: &str, kid: &str) -> String {
    let run = format!("exec -it {} sh -c {}", shq(ctn), shq(&ctn_inner(session, kid)));
    match engine {
        "docker" | "podman" => format!("{engine} {run}"),
        _ => format!("command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 && docker inspect {} >/dev/null 2>&1 && docker {run} || podman {run}", shq(ctn)),
    }
}

#[allow(clippy::too_many_arguments)]
fn build_command(entry: &Entry, ctn: &str, engine: &str, session: &str, kid: &str) -> CommandBuilder {
    if entry.kind == "local" {
        if !ctn.is_empty() {
            // 本机容器:与 ssh 目标同一条 exec 命令直接本机跑(local 分支曾忽略 ctn=登容器实为宿主 shell)
            let mut c = CommandBuilder::new("sh");
            c.arg("-c");
            c.arg(ctn_exec(ctn, engine, session, kid));
            c.env("TERM", "xterm-256color");
            return c;
        }
        // 本机:Windows=PowerShell(自己登录自己),Unix=登录 shell
        let mut cmd = if cfg!(windows) {
            let mut c = CommandBuilder::new("powershell");
            c.arg("-NoLogo");
            c
        } else {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
            let mut c = CommandBuilder::new(shell);
            c.arg("-l");
            c
        };
        if !session.is_empty() && cfg!(unix) {
            // local 的 tmux 会话(Unix)
            let mut c = CommandBuilder::new("tmux");
            c.arg("new");
            c.arg("-A");
            c.arg("-s");
            c.arg(session);
            cmd = c;
        }
        cmd.env("TERM", "xterm-256color");
        return cmd;
    }

    // ssh 目标:统一先拼完整 ssh argv(选项/-l/目标/ctn/session 变体),再决定直接执行还是包一层用户名询问
    let target = if entry.addr.is_empty() { entry.name.clone() } else { entry.addr.clone() };
    let ask_user = entry.user.is_empty() && !target.contains('@');   // 用户名未知:终端里先问(密码由 ssh 原生提示)

    let mut argv: Vec<String> = vec![
        "-o".into(), "StrictHostKeyChecking=accept-new".into(),
        "-o".into(), "LogLevel=ERROR".into(),   // 抑制首连 known_hosts 提示等 stderr 噪声(闪现后被 tmux 清屏盖掉,像"一闪而过的错误")
        "-o".into(), "ConnectTimeout=20".into(),
        "-o".into(), "ServerAliveInterval=30".into(),
        "-o".into(), "ServerAliveCountMax=4".into(),
    ];
    if !entry.port.is_empty() {
        argv.push("-p".into());
        argv.push(entry.port.clone());
    }
    if !entry.user.is_empty() {
        argv.push("-l".into());
        argv.push(entry.user.clone());
    }
    argv.push(target.clone());
    if !ctn.is_empty() {
        argv.push("-tt".into());
        argv.push(ctn_exec(ctn, engine, session, kid));
    } else if !session.is_empty() {
        argv.push("-tt".into());
        // ssh 直连 tmux(非容器):sshd 断开会关 pty master,client 收 EOF/HUP 自然退出,不泄
        argv.push(ctn_inner(session, kid));
    }

    let mut c = if ask_user {
        // read 用户名 → exec ssh -l "$u" <完整参数>(引号逐个保真,经远端 sh 还原)
        let tail = argv.iter().map(|a| shq(a)).collect::<Vec<_>>().join(" ");
        let mut c = CommandBuilder::new("sh");
        c.arg("-c");
        c.arg(format!("read -p '登录用户名: ' u && exec ssh -l \"$u\" {tail}"));
        c
    } else {
        let mut c = CommandBuilder::new("ssh");
        for a in &argv {
            c.arg(a.as_str());
        }
        c
    };

    // 密码:SSH_ASKPASS 注入(Unix;Windows OpenSSH 不支持 force,密钥认证不受影响)
    #[cfg(unix)]
    if !entry.pass.is_empty() {
        c.env("TERM_GATEWAY_PASS", entry.pass.as_str());
        c.env("SSH_ASKPASS", askpass_path().to_string_lossy().as_ref());
        c.env("SSH_ASKPASS_REQUIRE", "force");
        c.env("DISPLAY", ":0");
    }
    #[cfg(not(unix))]
    let _ = &entry.pass;
    c.env("TERM", "xterm-256color");
    c
}

/// 升级入口:鉴权(cookie/Bearer)→ 解析目标 → 泵
pub async fn handler(
    State((reg, auth)): State<(Arc<Registry>, Arc<crate::auth::Auth>)>,
    headers: axum::http::HeaderMap,
    Query(q): Query<WsQuery>,
    ws: WebSocketUpgrade,
) -> axum::response::Response {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;
    if !auth.check(&headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(entry) = reg.resolve(&q.target) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let (ctn, engine, session) = (q.ctn, q.engine, q.session);
    ws.on_upgrade(move |socket| pump(socket, entry, ctn, engine, session)).into_response()
}

/// 主泵(由 main.rs 在鉴权后调用)
pub async fn pump(mut ws: WebSocket, entry: Entry, ctn: String, engine: String, session: String) {
    use portable_pty::{NativePtySystem, PtySize, PtySystem as _};
    let pty_sys = NativePtySystem::default();   // 具体类型(零字段):Send,可跨 await
    let size = PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 };
    let pair = match pty_sys.openpty(size) {
        Ok(p) => p,
        Err(e) => { let _ = ws.send(Message::Text(format!("__ERR__pty 打开失败:{e}").into())).await; return; }
    };
    // 本连接唯一标记:容器内滞留进程 environ 带 KEEPER_ID=<kid>,断开时按此精确清理。
    // pid+纳秒零填充定长:environ 是 NUL 分隔字节流、grep 无词边界,变长 kid 互为前缀会误杀
    let kid = format!("kt{:07}{:019}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
    let mut cmd = build_command(&entry, &ctn, &engine, &session, &kid);
    let home = if cfg!(windows) {
        std::path::PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
    } else {
        std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default())
    };
    if home.exists() { cmd.cwd(&home); }
    let mut child = match pair.slave.spawn_command(cmd) {
        Ok(c) => c,
        Err(e) => { let _ = ws.send(Message::Text(format!("__ERR__进程启动失败:{e}").into())).await; return; }
    };
    drop(pair.slave);

    // portable-pty 的 reader 是同步 Read:出向泵放阻塞线程(spawn_blocking + blocking_send)
    let mut reader = match pair.master.try_clone_reader() {
        Ok(r) => r,
        Err(e) => { let _ = ws.send(Message::Text(format!("__ERR__pty 读取失败:{e}").into())).await; return; }
    };
    let mut writer = match pair.master.take_writer() {
        Ok(w) => w,
        Err(e) => { let _ = ws.send(Message::Text(format!("__ERR__pty 写入失败:{e}").into())).await; return; }
    };
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Message>(64);
    let pump_out = tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let mut buf = vec![0u8; 65536];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx.blocking_send(Message::Binary(buf[..n].to_vec().into())).is_err() {
                        break;
                    }
                }
            }
        }
        let _ = tx.blocking_send(Message::Text("__ERR__".into()));
    });

    let master = pair.master;
    loop {
        tokio::select! {
            m = ws.recv() => {
                match m {
                    Some(Ok(Message::Binary(data))) => {
                        use std::io::Write;
                        let _ = writer.write_all(&data);
                    }
                    Some(Ok(Message::Text(t))) => {
                        // {"cols","rows"}=resize;其他(如 ping)忽略
                        if let Ok(v) = serde_json::from_str::<HashMap<String, serde_json::Value>>(&t) {
                            let (c, r) = (v.get("cols").and_then(|x| x.as_u64()), v.get("rows").and_then(|x| x.as_u64()));
                            if let (Some(c), Some(r)) = (c, r) {
                                let _ = master.resize(PtySize { rows: r as u16, cols: c as u16, pixel_width: 0, pixel_height: 0 });
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
            m = rx.recv() => {
                match m {
                    Some(msg) => { if ws.send(msg).await.is_err() { break; } }
                    None => break,
                }
            }
        }
    }
    pump_out.abort();
    let _ = child.kill();
    let _ = child.wait();
    // 容器连接(含 mux 会话与普通 shell):按 kid 精确杀掉本连接泄在容器内的滞留进程
    // (environ 匹配,不伤同容器其他活连接;tmux 会话留在 server,保活语义不变)。
    // docker exec 无"断开即杀"语义故须主动杀;ssh 直连 tmux(sshd 断开关 pty master)与
    // 本机 tmux(本机 pty 断)client 自然退出不泄。普通 shell 若引擎侧正常发了 SIGHUP、
    // grep 不到活进程则空转一次,无害。异步发不拖断开响应;超时由 run_on 兜底,
    // 清理失败不影响下次(每次连接独立 kid)。
    if !ctn.is_empty() {
        let (e, c, g, k) = (entry.clone(), ctn.clone(), engine.clone(), kid);
        tokio::spawn(async move {
            let script = format!("for d in /proc/[0-9]*; do grep -aq 'KEEPER_ID={k}' \"$d/environ\" 2>/dev/null && kill ${{d#/proc/}} 2>/dev/null; done");
            let _ = crate::fsx::run_on(&e, &c, &g, &script, 10).await;
        });
    }
}
