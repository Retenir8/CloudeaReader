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
pub trait LicenseCheck {
    fn licensed(&self) -> bool;
}
pub struct LocalLicense;
impl LicenseCheck for LocalLicense {
    fn licensed(&self) -> bool {
        false
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    struct TestLicense;
    impl LicenseCheck for TestLicense {
        fn licensed(&self) -> bool {
            true
        }
    }
    #[test]
    fn policies_fail_closed() {
        assert!(!LocalLicense.licensed());
        assert!(TestLicense.licensed());
        for mode in [NetworkMode::Offline, NetworkMode::OnDemand] {
            assert!(!mode.allows(RequestOrigin::Background))
        }
        assert!(!NetworkMode::Offline.allows(RequestOrigin::UserAction));
        assert!(NetworkMode::OnDemand.allows(RequestOrigin::UserAction));
    }
}
