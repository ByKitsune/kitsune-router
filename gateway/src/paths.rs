//! Route names and export lists are derived at release time. The runtime has
//! no dependency on the checkout, Next build output, or a parser.
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::LazyLock};

#[derive(Serialize, Deserialize)]
pub struct Route {
    pub path: String,
    pub methods: Vec<String>,
    pub allow: String,
}
#[derive(Deserialize)]
pub struct Routes {
    pub routes: Vec<Route>,
    pub cors: BTreeMap<String, String>,
    pub ollama: serde_json::Value,
    pub locales: Vec<String>,
}
pub static TABLE: LazyLock<Routes> = LazyLock::new(|| {
    let mut data: Routes = serde_json::from_str(include_str!("../catalog/routes.json"))
        .expect("compiled route catalog");
    // A fixed segment wins over a parameter, then a catch-all.
    data.routes.sort_by_cached_key(|r| {
        r.path
            .split('/')
            .map(|s| {
                if s.starts_with("[...") {
                    2
                } else if s.starts_with('[') {
                    1
                } else {
                    0
                }
            })
            .collect::<Vec<_>>()
    });
    data
});
pub fn under(path: &str, base: &str) -> bool {
    path == base
        || path
            .strip_prefix(base)
            .is_some_and(|after| after.starts_with('/'))
}
pub fn canonical(path: &str) -> String {
    let path = path.trim_end_matches('/');
    if path == "/responses" || under(path, "/codex") {
        return "/api/v1/responses".to_owned();
    }
    if under(path, "/v1/v1") {
        return format!("/api{}", &path[3..]);
    }
    if under(path, "/v1") || under(path, "/v1beta") {
        return format!("/api{path}");
    }
    if path.is_empty() {
        return "/".into();
    }
    path.to_owned()
}
pub fn inference(path: &str) -> bool {
    under(path, "/api/v1") || under(path, "/api/v1beta")
}
pub fn lookup(path: &str) -> Option<&'static Route> {
    TABLE.routes.iter().find(|r| {
        let mut parts = path.split('/');
        for token in r.path.split('/') {
            let Some(v) = parts.next() else { return false };
            if token.starts_with("[...") {
                return !v.is_empty() && parts.all(|x| !x.is_empty());
            }
            if token.starts_with('[') {
                if v.is_empty() {
                    return false;
                }
            } else if token != v {
                return false;
            }
        }
        parts.next().is_none()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_op() {
        assert_eq!(TABLE.routes.len(), 164);
        assert_eq!(
            TABLE.routes.iter().map(|t| t.methods.len()).sum::<usize>(),
            261
        );
        for r in &TABLE.routes {
            let path = r
                .path
                .split('/')
                .map(|t| {
                    if t.starts_with("[...") {
                        "sample/nested"
                    } else if t.starts_with('[') {
                        "sample"
                    } else {
                        t
                    }
                })
                .collect::<Vec<_>>()
                .join("/");
            assert_eq!(lookup(&path).unwrap().path, r.path);
            if inference(&path) {
                assert_eq!(canonical(&path[4..]), path);
                if under(&path, "/api/v1") {
                    assert_eq!(canonical(&format!("/v1{}", &path[4..])), path)
                }
            }
        }
    }
    #[test]
    fn precedence() {
        for p in [
            "/api/v1/models/info",
            "/api/oauth/codex/import-token",
            "/api/usage/stats",
            "/api/providers/client",
        ] {
            assert_eq!(lookup(p).unwrap().path, p)
        }
        for p in ["/codex", "/codex/foo/bar", "/responses"] {
            assert_eq!(canonical(p), "/api/v1/responses")
        }
        assert!(!inference(&canonical("/v1extra")));
        assert!(lookup("/api/v1beta").is_none());
    }
}
