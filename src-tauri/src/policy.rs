use serde::{Deserialize, Serialize};
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NetworkMode {
    Offline,
    OnDemand,
}
#[derive(Debug, Clone, Copy)]
pub enum RequestOrigin {
    Background,
    UserAction,
}
impl NetworkMode {
    pub fn allows(self, origin: RequestOrigin) -> bool {
        matches!((self, origin), (Self::OnDemand, RequestOrigin::UserAction))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policies_fail_closed() {
        for mode in [NetworkMode::Offline, NetworkMode::OnDemand] {
            assert!(!mode.allows(RequestOrigin::Background))
        }
        assert!(!NetworkMode::Offline.allows(RequestOrigin::UserAction));
        assert!(NetworkMode::OnDemand.allows(RequestOrigin::UserAction));
    }
}
