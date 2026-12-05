//! Which hosts the app may reach and how each service expects to be asked: the same table the
//! Worker uses (web/worker/services.json), read at build time so the two can't drift apart.

use serde::Deserialize;

const SERVICES: &str = include_str!("../../../web/worker/services.json");

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Profile {
    pub ua: Option<String>,
    pub origin: Option<String>,
    pub referer: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct Service {
    suffixes: Vec<String>,
    profile: Profile,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Policy {
    services: Vec<Service>,
    /// Headers the site may send through as they are.
    pub pass: Vec<String>,
    /// x-yc-* → the header a page can't set itself.
    pub forbidden: std::collections::BTreeMap<String, String>,
    /// Response headers that would tie the answer to the service's site rather than ours.
    pub drop: Vec<String>,
    soundcloud_suffixes: Vec<String>,
}

fn matches(host: &str, suffixes: &[String]) -> bool {
    suffixes.iter().any(|s| host == s || host.strip_suffix(s.as_str()).is_some_and(|rest| rest.ends_with('.')))
}

impl Policy {
    pub fn load() -> Policy {
        serde_json::from_str(SERVICES).expect("web/worker/services.json is valid")
    }

    pub fn profile_of(&self, host: &str) -> Option<&Profile> {
        self.services.iter().find(|s| matches(host, &s.suffixes)).map(|s| &s.profile)
    }

    pub fn is_soundcloud(&self, host: &str) -> bool {
        matches(host, &self.soundcloud_suffixes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suffixes_match_whole_labels_only() {
        let p = Policy::load();
        assert!(p.profile_of("api-v2.soundcloud.com").is_some());
        assert!(p.profile_of("soundcloud.com").is_some());
        assert!(p.profile_of("evilsoundcloud.com").is_none());
        assert!(p.profile_of("soundcloud.com.evil.com").is_none());
        assert!(p.is_soundcloud("cf-hls-media.sndcdn.com"));
        assert!(p.profile_of("s82vla.storage.yandex.net").is_some(), "Yandex audio storage");
        assert!(!p.is_soundcloud("api.music.yandex.net"));
        // Last.fm scrobbling goes through the same relay: refused, nothing is scrobbled.
        assert!(p.profile_of("ws.audioscrobbler.com").is_some(), "Last.fm scrobbling");
    }
}
