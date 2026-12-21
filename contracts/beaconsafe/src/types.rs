use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, String};

pub const CANARY_TAG: &str = "canary";
pub const STABLE_TAG: &str = "stable";
pub const MAX_DELAY_SECS: u64 = 30 * 24 * 60 * 60; // 30 days max safety bound
pub const MIN_DELAY_FLOOR_SECS: u64 = 10; // low floor for testnet demos; prod teams pass >= 86400
pub const PQ_CONTEXT: &[u8] = b"beaconsafe-pq-guardian-v1";
pub const PQ_ACTION_VETO: u8 = 1;
pub const PQ_ACTION_UNPAUSE: u8 = 2;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum BeaconError {
    AlreadyInitialized = 1,
    Paused = 2,
    PqLockActive = 3,
    ProposalNotFound = 4,
    InvalidProposalStatus = 5,
    ActiveProposalExists = 6,
    TimelockActive = 7,
    InvalidLane = 8,
    SameWasmHash = 9,
    InvalidDelay = 10,
    InvalidNonce = 11,
    NoRollbackTarget = 12,
    DuplicateVault = 13,
    /// The proposal exists but is not the one currently staged on `canary`.
    NotActiveProposal = 14,
    /// Caller is not the configured admin.
    Unauthorized = 15,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Lane {
    Canary = 0,
    Stable = 1,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum ProposalStatus {
    CanaryActive = 0,
    Promoted = 1,
    VetoedByPq = 2,
    Aborted = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proposal {
    pub id: u64,
    pub label: String,
    pub new_wasm: BytesN<32>,
    pub prev_stable_wasm: BytesN<32>,
    pub created_at: u64,
    pub eta: u64,
    pub status: ProposalStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultRecord {
    pub address: Address,
    pub name: String,
    pub lane: Lane,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ControllerState {
    pub admin: Address,
    pub min_delay_secs: u64,
    pub canary_wasm: BytesN<32>,
    pub stable_wasm: BytesN<32>,
    pub stable_prev_wasm: BytesN<32>,
    pub paused: bool,
    pub pq_locked: bool,
    pub pq_nonce: u64,
    pub active_proposal_id: u64,
    pub proposal_count: u64,
    pub vault_count: u32,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    MinDelaySecs,
    PqGuardianPubkey,
    PqNonce,
    Paused,
    PqLocked,
    StablePrevWasm,
    ActiveProposalId,
    NextProposalId,
    Proposal(u64),
    Fleet,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultDeployedEvent {
    #[topic]
    pub lane: u32,
    pub vault: Address,
    pub name: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CanaryProposedEvent {
    #[topic]
    pub proposal_id: u64,
    pub label: String,
    pub new_wasm: BytesN<32>,
    pub eta: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqVetoedEvent {
    #[topic]
    pub proposal_id: u64,
    pub reverted_to: BytesN<32>,
    pub nonce: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CanaryAbortedEvent {
    #[topic]
    pub proposal_id: u64,
    pub reverted_to: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FleetPromotedEvent {
    #[topic]
    pub proposal_id: u64,
    pub new_wasm: BytesN<32>,
    pub prev_stable_wasm: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EmergencyRollbackEvent {
    #[topic]
    pub rolled_back_from: BytesN<32>,
    pub reverted_to: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnpausedEvent {
    #[topic]
    pub by_pq_guardian: bool,
    pub nonce: u64,
}
