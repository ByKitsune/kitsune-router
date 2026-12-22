//! Binary-only entry point. No gateway listener, model transport, prompt,
//! token, configuration file or session is passed to the official agent.
use anyhow::{bail, ensure, Context, Result};
use clap::Subcommand;
use std::{
    env,
    ffi::OsStr,
    io::{self, IsTerminal},
    path::PathBuf,
    process::{Command, Stdio},
};

#[derive(Subcommand, Clone, Copy)]
pub(super) enum Agent {
    /// Open the official installed Antigravity CLI (agy) interactively
    Antigravity,
    /// Open the official installed Gemini CLI (gemini) interactively
    GeminiCli,
}

impl Agent {
    fn binary(self) -> &'static str {
        match (self, cfg!(windows)) {
            (Self::Antigravity, false) => "agy",
            (Self::Antigravity, true) => "agy.exe",
            (Self::GeminiCli, false) => "gemini",
            (Self::GeminiCli, true) => "gemini.exe",
        }
    }
}

// Only pass through normal OS, terminal, locale and home-directory settings.
// No credential copying, custom instructions, endpoint settings or shell.
const SESSION_ENV: &[&str] = &[
    "HOME",
    "USER",
    "LOGNAME",
    "PATH",
    "SHELL",
    "TERM",
    "COLORTERM",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "TMP",
    "TEMP",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "HOMEDRIVE",
    "HOMEPATH",
    "SYSTEMROOT",
    "WINDIR",
    "PATHEXT",
];

fn installed(agent: Agent, path: &OsStr) -> Result<PathBuf> {
    // Never let a relative PATH component or the platform's automatic
    // current-directory lookup select an executable from a checkout.
    for dir in env::split_paths(path).filter(|dir| dir.is_absolute()) {
        let program = dir.join(agent.binary());
        let Ok(meta) = program.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if meta.permissions().mode() & 0o111 == 0 {
                continue;
            }
        }
        return Ok(program);
    }
    bail!("Official agent executable ({}) not found. Install it from the publisher and add its directory to PATH. Shell aliases and Windows script shims are unsupported.",agent.binary())
}

fn command(agent: Agent, path: &OsStr, interactive: bool) -> Result<Command> {
    ensure!(
        cfg!(any(target_os = "linux", target_os = "macos", windows)),
        "Interactive agent launch is unsupported on this operating system"
    );
    let program = installed(agent, path)?;
    ensure!(interactive,"The official agent requires an interactive terminal for stdin, stdout and stderr. Piped and redirected sessions are unsupported.");
    let mut child = Command::new(program);
    child
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    child.env_clear();
    for &name in SESSION_ENV {
        if let Some(value) = env::var_os(name) {
            child.env(name, value);
        }
    }
    Ok(child)
}

impl Agent {
    pub(super) fn launch(self) -> Result<()> {
        let terminal =
            io::stdin().is_terminal() && io::stdout().is_terminal() && io::stderr().is_terminal();
        let mut child = command(self, &env::var_os("PATH").unwrap_or_default(), terminal)?;
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // Exec preserves the TTY, foreground process group, exit status and
            // signal semantics. This call only returns on launch failure.
            Err(child.exec())
                .with_context(|| format!("Could not start the official agent ({})", self.binary()))
        }
        #[cfg(not(unix))]
        {
            let status = child.status().with_context(|| {
                format!("Could not start the official agent ({})", self.binary())
            })?;
            std::process::exit(status.code().unwrap_or(1))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Action, Cli};
    use clap::Parser;
    use std::fs;

    #[test]
    fn cli_accepts_only_an_interactive_agent_name() {
        assert!(matches!(
            Cli::try_parse_from(["kitsune-router", "agent", "antigravity"])
                .unwrap()
                .command,
            Action::Agent {
                agent: Agent::Antigravity
            }
        ));
        assert!(matches!(
            Cli::try_parse_from(["kitsune-router", "agent", "gemini-cli"])
                .unwrap()
                .command,
            Action::Agent {
                agent: Agent::GeminiCli
            }
        ));
        for extra in [
            "--headless",
            "--prompt",
            "input",
            "--model",
            "--api-key",
            "--native",
        ] {
            for name in ["antigravity", "gemini-cli"] {
                assert!(Cli::try_parse_from(["kitsune-router", "agent", name, extra]).is_err());
            }
        }
        assert!(Cli::try_parse_from(["kitsune-router", "agent", "custom"]).is_err());
        assert!(
            Cli::try_parse_from(["kitsune-router", "agent", "antigravity", "--", "prompt"])
                .is_err()
        );
    }

    #[test]
    fn no_shell_install_or_relative_binary_fallback() {
        let empty = tempfile::tempdir().unwrap();
        let path = env::join_paths([empty.path(), std::path::Path::new(".")]).unwrap();
        assert!(installed(Agent::Antigravity, &path)
            .unwrap_err()
            .to_string()
            .contains("not found"));
    }

    #[test]
    fn launch_requires_terminal_and_uses_no_arguments_or_injected_credentials() {
        let dir = tempfile::tempdir().unwrap();
        for agent in [Agent::Antigravity, Agent::GeminiCli] {
            let program = dir.path().join(agent.binary());
            fs::write(&program, b"test placeholder").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
            }
            let path = env::join_paths([dir.path()]).unwrap();
            assert!(command(agent, &path, false)
                .unwrap_err()
                .to_string()
                .contains("interactive terminal"));
            let cmd = command(agent, &path, true).unwrap();
            assert_eq!(cmd.get_program(), program);
            assert_eq!(cmd.get_args().count(), 0);
            assert!(cmd
                .get_envs()
                .all(|(name, _)| SESSION_ENV.iter().any(|key| name == OsStr::new(key))));
        }
    }
}
