#![no_std]

//! BeaconSafe: Timelocked canary rollout, rollback, and post-quantum guardian veto
//! controller for Stellar Protocol 28 CAP-85 (`ContractExecutable::ExternalRef`) fleets.
//!
//! Combines:
//! - CAP-85 `executable_refs()` (`canary` + `stable` ExternalRef tags) for isolated
//!   canary upgrades and single-tx atomic fleet promotions / rollbacks.
//! - CAP-87 `ml_dsa_44_verify` (NIST FIPS 204) for post-quantum guardian vetoes that
//!   a compromised Ed25519 hot key cannot override.

mod types;

use soroban_sdk::{
    contract, contractimpl, Address, Bytes, BytesN, ContractExecutable, ContractExecutableRef, Env,
    String, Vec,
};
pub use types::*;

const TTL_THRESHOLD: u32 = 17_280; // ~1 day of ledgers
const TTL_EXTEND_TO: u32 = 518_400; // ~30 days of ledgers

#[contract]
pub struct BeaconSafe;

#[contractimpl]
impl BeaconSafe {
    /// Atomic constructor: initializes both `canary` and `stable` CAP-85 executable refs
    /// to `initial_wasm_hash`, pins the rollback target, and stores the FIPS 204 ML-DSA-44
    /// guardian public key (1,312 bytes).
    pub fn __constructor(
        env: Env,
        admin: Address,
        min_delay_secs: u64,
        initial_wasm_hash: BytesN<32>,
        pq_guardian_pubkey: BytesN<1312>,
    ) -> Result<(), BeaconError> {
        if !(MIN_DELAY_FLOOR_SECS..=MAX_DELAY_SECS).contains(&min_delay_secs) {
            return Err(BeaconError::InvalidDelay);
        }

        let canary_tag = String::from_str(&env, CANARY_TAG);
        let stable_tag = String::from_str(&env, STABLE_TAG);

        env.executable_refs().set(&canary_tag, &initial_wasm_hash);
        env.executable_refs().set(&stable_tag, &initial_wasm_hash);
        Self::bump_refs(&env);

        let store = env.storage().instance();
        store.set(&DataKey::Admin, &admin);
        store.set(&DataKey::MinDelaySecs, &min_delay_secs);
        store.set(&DataKey::PqGuardianPubkey, &pq_guardian_pubkey);
        store.set(&DataKey::PqNonce, &0u64);
        store.set(&DataKey::Paused, &false);
        store.set(&DataKey::PqLocked, &false);
        store.set(&DataKey::StablePrevWasm, &initial_wasm_hash);
        store.set(&DataKey::ActiveProposalId, &0u64);
        store.set(&DataKey::NextProposalId, &1u64);
        store.set(&DataKey::Fleet, &Vec::<VaultRecord>::new(&env));
        Ok(())
    }

    /// Deploy a follower vault bound via CAP-85 `ContractExecutable::ExternalRef`
    /// to either the `canary` or `stable` tag owned by this BeaconSafe contract.
    pub fn deploy_vault(
        env: Env,
        admin_caller: Address,
        lane: Lane,
        salt: BytesN<32>,
        name: String,
        vault_owner: Address,
    ) -> Result<Address, BeaconError> {
        Self::require_admin(&env, &admin_caller)?;
        let tag_str = match lane {
            Lane::Canary => CANARY_TAG,
            Lane::Stable => STABLE_TAG,
        };
        let exec = ContractExecutable::ExternalRef(ContractExecutableRef {
            owner: env.current_contract_address(),
            tag: String::from_str(&env, tag_str),
        });
        let vault_addr = env
            .deployer()
            .with_current_contract(salt)
            .deploy_contract(exec, (name.clone(), vault_owner));

        let mut fleet: Vec<VaultRecord> = env
            .storage()
            .instance()
            .get(&DataKey::Fleet)
            .unwrap_or_else(|| Vec::new(&env));
        for existing in fleet.iter() {
            if existing.address == vault_addr {
                return Err(BeaconError::DuplicateVault);
            }
        }
        fleet.push_back(VaultRecord {
            address: vault_addr.clone(),
            name: name.clone(),
            lane,
        });
        env.storage().instance().set(&DataKey::Fleet, &fleet);
        Self::bump_refs(&env);

        VaultDeployedEvent {
            lane: lane as u32,
            vault: vault_addr.clone(),
            name,
        }
        .publish(&env);

        Ok(vault_addr)
    }

    /// Stage a new WASM hash onto the `canary` lane ONLY.
    /// Production (`stable`) contracts remain untouched until timelock elapses without veto.
    pub fn propose_canary_upgrade(
        env: Env,
        admin_caller: Address,
        new_wasm_hash: BytesN<32>,
        label: String,
    ) -> Result<u64, BeaconError> {
        Self::require_admin(&env, &admin_caller)?;
        let store = env.storage().instance();
        if store.get(&DataKey::Paused).unwrap_or(false) {
            return Err(BeaconError::Paused);
        }
        if store.get(&DataKey::ActiveProposalId).unwrap_or(0u64) != 0u64 {
            return Err(BeaconError::ActiveProposalExists);
        }

        let stable_tag = String::from_str(&env, STABLE_TAG);
        let canary_tag = String::from_str(&env, CANARY_TAG);
        let stable_wasm = env
            .executable_refs()
            .get(&stable_tag)
            .ok_or(BeaconError::NoRollbackTarget)?;
        if new_wasm_hash == stable_wasm {
            return Err(BeaconError::SameWasmHash);
        }

        let delay: u64 = store
            .get(&DataKey::MinDelaySecs)
            .unwrap_or(MIN_DELAY_FLOOR_SECS);
        let now = env.ledger().timestamp();
        let eta = now + delay;
        let id: u64 = store.get(&DataKey::NextProposalId).unwrap_or(1u64);

        let proposal = Proposal {
            id,
            label: label.clone(),
            new_wasm: new_wasm_hash.clone(),
            prev_stable_wasm: stable_wasm,
            created_at: now,
            eta,
            status: ProposalStatus::CanaryActive,
        };

        // Switch ONLY the canary ExternalRef tag. Production vaults are unaffected.
        env.executable_refs().set(&canary_tag, &new_wasm_hash);
        Self::bump_refs(&env);

        store.set(&DataKey::Proposal(id), &proposal);
        store.set(&DataKey::ActiveProposalId, &id);
        store.set(&DataKey::NextProposalId, &(id + 1));

        CanaryProposedEvent {
            proposal_id: id,
            label,
            new_wasm: new_wasm_hash,
            eta,
        }
        .publish(&env);

        Ok(id)
    }

    /// Permissionless post-quantum guardian veto (CAP-87 `ml_dsa_44_verify`).
    /// Reverts `canary` back to `stable_wasm`, locks promotions (`pq_locked = true`),
    /// and prevents a compromised Ed25519 admin key from unpausing or promoting.
    pub fn veto_canary_pq(
        env: Env,
        proposal_id: u64,
        nonce: u64,
        signature: BytesN<2420>,
    ) -> Result<(), BeaconError> {
        let store = env.storage().instance();
        let expected_nonce: u64 = store.get(&DataKey::PqNonce).unwrap_or(0u64);
        if nonce != expected_nonce {
            return Err(BeaconError::InvalidNonce);
        }

        let mut proposal: Proposal = store
            .get(&DataKey::Proposal(proposal_id))
            .ok_or(BeaconError::ProposalNotFound)?;
        if proposal.status != ProposalStatus::CanaryActive {
            return Err(BeaconError::InvalidProposalStatus);
        }
        Self::require_active(&store, proposal_id)?;

        let pubkey: BytesN<1312> = store
            .get(&DataKey::PqGuardianPubkey)
            .expect("missing pq guardian pubkey");
        let msg = Self::build_pq_message(
            &env,
            PQ_ACTION_VETO,
            proposal_id,
            nonce,
            &proposal.prev_stable_wasm,
        );
        let ctx = Bytes::from_slice(&env, PQ_CONTEXT);
        // Traps if signature is invalid, forged, or signed over a different action/nonce/contract.
        env.crypto()
            .ml_dsa_44_verify(&pubkey, &msg, &signature, &ctx);

        let canary_tag = String::from_str(&env, CANARY_TAG);
        env.executable_refs()
            .set(&canary_tag, &proposal.prev_stable_wasm);
        Self::bump_refs(&env);

        proposal.status = ProposalStatus::VetoedByPq;
        store.set(&DataKey::Proposal(proposal_id), &proposal);
        store.set(&DataKey::ActiveProposalId, &0u64);
        store.set(&DataKey::PqNonce, &(expected_nonce + 1));
        store.set(&DataKey::Paused, &true);
        store.set(&DataKey::PqLocked, &true);

        PqVetoedEvent {
            proposal_id,
            reverted_to: proposal.prev_stable_wasm,
            nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Admin-initiated canary abort (non-emergency rollback of canary lane only).
    pub fn admin_rollback_canary(
        env: Env,
        admin_caller: Address,
        proposal_id: u64,
    ) -> Result<(), BeaconError> {
        Self::require_admin(&env, &admin_caller)?;
        let store = env.storage().instance();
        let mut proposal: Proposal = store
            .get(&DataKey::Proposal(proposal_id))
            .ok_or(BeaconError::ProposalNotFound)?;
        if proposal.status != ProposalStatus::CanaryActive {
            return Err(BeaconError::InvalidProposalStatus);
        }
        Self::require_active(&store, proposal_id)?;

        let canary_tag = String::from_str(&env, CANARY_TAG);
        env.executable_refs()
            .set(&canary_tag, &proposal.prev_stable_wasm);
        Self::bump_refs(&env);

        proposal.status = ProposalStatus::Aborted;
        store.set(&DataKey::Proposal(proposal_id), &proposal);
        store.set(&DataKey::ActiveProposalId, &0u64);

        CanaryAbortedEvent {
            proposal_id,
            reverted_to: proposal.prev_stable_wasm,
        }
        .publish(&env);

        Ok(())
    }

    /// Promote the verified canary WASM atomically to ALL `stable` fleet vaults in 1 tx
    /// once the on-chain timelock expires and the controller is not paused/vetoed.
    pub fn promote_to_stable(
        env: Env,
        admin_caller: Address,
        proposal_id: u64,
    ) -> Result<(), BeaconError> {
        Self::require_admin(&env, &admin_caller)?;
        let store = env.storage().instance();
        if store.get(&DataKey::Paused).unwrap_or(false) {
            return Err(BeaconError::Paused);
        }

        let mut proposal: Proposal = store
            .get(&DataKey::Proposal(proposal_id))
            .ok_or(BeaconError::ProposalNotFound)?;
        if proposal.status != ProposalStatus::CanaryActive {
            return Err(BeaconError::InvalidProposalStatus);
        }
        Self::require_active(&store, proposal_id)?;
        if env.ledger().timestamp() < proposal.eta {
            return Err(BeaconError::TimelockActive);
        }

        let stable_tag = String::from_str(&env, STABLE_TAG);
        let current_stable = env
            .executable_refs()
            .get(&stable_tag)
            .ok_or(BeaconError::NoRollbackTarget)?;

        // Pin previous stable hash for 1-tx fleet rollback, then atomically upgrade stable tag.
        store.set(&DataKey::StablePrevWasm, &current_stable);
        env.executable_refs().set(&stable_tag, &proposal.new_wasm);
        Self::bump_refs(&env);

        proposal.status = ProposalStatus::Promoted;
        store.set(&DataKey::Proposal(proposal_id), &proposal);
        store.set(&DataKey::ActiveProposalId, &0u64);

        FleetPromotedEvent {
            proposal_id,
            new_wasm: proposal.new_wasm,
            prev_stable_wasm: current_stable,
        }
        .publish(&env);

        Ok(())
    }

    /// 1-transaction atomic emergency rollback of BOTH `stable` and `canary` lanes
    /// back to `stable_prev_wasm`. Pauses future proposals until reviewed.
    pub fn emergency_rollback_stable(
        env: Env,
        admin_caller: Address,
    ) -> Result<BytesN<32>, BeaconError> {
        Self::require_admin(&env, &admin_caller)?;
        let store = env.storage().instance();
        let stable_tag = String::from_str(&env, STABLE_TAG);
        let canary_tag = String::from_str(&env, CANARY_TAG);
        let current_stable = env
            .executable_refs()
            .get(&stable_tag)
            .ok_or(BeaconError::NoRollbackTarget)?;
        let prev_stable: BytesN<32> = store
            .get(&DataKey::StablePrevWasm)
            .ok_or(BeaconError::NoRollbackTarget)?;
        if prev_stable == current_stable {
            return Err(BeaconError::NoRollbackTarget);
        }

        env.executable_refs().set(&stable_tag, &prev_stable);
        env.executable_refs().set(&canary_tag, &prev_stable);
        Self::bump_refs(&env);

        // Cancel any proposal still staged on canary: the canary lane was just reverted, so
        // leaving it `CanaryActive` would let it be promoted after unpause without re-testing.
        let active: u64 = store.get(&DataKey::ActiveProposalId).unwrap_or(0u64);
        if active != 0 {
            if let Some(mut p) = store.get::<DataKey, Proposal>(&DataKey::Proposal(active)) {
                p.status = ProposalStatus::Aborted;
                store.set(&DataKey::Proposal(active), &p);
            }
        }
        store.set(&DataKey::ActiveProposalId, &0u64);
        store.set(&DataKey::Paused, &true);

        EmergencyRollbackEvent {
            rolled_back_from: current_stable,
            reverted_to: prev_stable.clone(),
        }
        .publish(&env);

        Ok(prev_stable)
    }

    /// Admin unpause (blocked if a post-quantum guardian veto triggered `pq_locked`).
    pub fn unpause_admin(env: Env, admin_caller: Address) -> Result<(), BeaconError> {
        Self::require_admin(&env, &admin_caller)?;
        let store = env.storage().instance();
        if store.get(&DataKey::PqLocked).unwrap_or(false) {
            return Err(BeaconError::PqLockActive);
        }
        store.set(&DataKey::Paused, &false);
        UnpausedEvent {
            by_pq_guardian: false,
            nonce: store.get(&DataKey::PqNonce).unwrap_or(0u64),
        }
        .publish(&env);
        Ok(())
    }

    /// Post-quantum guardian unpause (clears both `paused` and `pq_locked`).
    pub fn unpause_pq(env: Env, nonce: u64, signature: BytesN<2420>) -> Result<(), BeaconError> {
        let store = env.storage().instance();
        let expected_nonce: u64 = store.get(&DataKey::PqNonce).unwrap_or(0u64);
        if nonce != expected_nonce {
            return Err(BeaconError::InvalidNonce);
        }
        let pubkey: BytesN<1312> = store
            .get(&DataKey::PqGuardianPubkey)
            .expect("missing pq guardian pubkey");
        let stable_wasm = env
            .executable_refs()
            .get(&String::from_str(&env, STABLE_TAG))
            .ok_or(BeaconError::NoRollbackTarget)?;

        let msg = Self::build_pq_message(&env, PQ_ACTION_UNPAUSE, 0u64, nonce, &stable_wasm);
        let ctx = Bytes::from_slice(&env, PQ_CONTEXT);
        env.crypto()
            .ml_dsa_44_verify(&pubkey, &msg, &signature, &ctx);

        store.set(&DataKey::PqNonce, &(expected_nonce + 1));
        store.set(&DataKey::Paused, &false);
        store.set(&DataKey::PqLocked, &false);

        UnpausedEvent {
            by_pq_guardian: true,
            nonce,
        }
        .publish(&env);

        Ok(())
    }

    // ---- Read-only views for Fleet Radar & CLI ----

    pub fn get_state(env: Env) -> ControllerState {
        let store = env.storage().instance();
        let canary_tag = String::from_str(&env, CANARY_TAG);
        let stable_tag = String::from_str(&env, STABLE_TAG);
        let canary_wasm = env.executable_refs().get(&canary_tag).unwrap();
        let stable_wasm = env.executable_refs().get(&stable_tag).unwrap();
        let fleet: Vec<VaultRecord> = store.get(&DataKey::Fleet).unwrap_or_else(|| Vec::new(&env));
        let next_id: u64 = store.get(&DataKey::NextProposalId).unwrap_or(1u64);

        ControllerState {
            admin: store.get(&DataKey::Admin).unwrap(),
            min_delay_secs: store.get(&DataKey::MinDelaySecs).unwrap_or(0u64),
            canary_wasm,
            stable_wasm,
            stable_prev_wasm: store.get(&DataKey::StablePrevWasm).unwrap(),
            paused: store.get(&DataKey::Paused).unwrap_or(false),
            pq_locked: store.get(&DataKey::PqLocked).unwrap_or(false),
            pq_nonce: store.get(&DataKey::PqNonce).unwrap_or(0u64),
            active_proposal_id: store.get(&DataKey::ActiveProposalId).unwrap_or(0u64),
            proposal_count: next_id.saturating_sub(1),
            vault_count: fleet.len(),
        }
    }

    pub fn get_proposal(env: Env, proposal_id: u64) -> Option<Proposal> {
        env.storage()
            .instance()
            .get(&DataKey::Proposal(proposal_id))
    }

    pub fn get_proposals(env: Env) -> Vec<Proposal> {
        let store = env.storage().instance();
        let next_id: u64 = store.get(&DataKey::NextProposalId).unwrap_or(1u64);
        let mut out = Vec::new(&env);
        for id in 1..next_id {
            if let Some(p) = store.get::<DataKey, Proposal>(&DataKey::Proposal(id)) {
                out.push_back(p);
            }
        }
        out
    }

    pub fn get_fleet(env: Env) -> Vec<VaultRecord> {
        env.storage()
            .instance()
            .get(&DataKey::Fleet)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn get_wasm_hash(env: Env, lane: Lane) -> Option<BytesN<32>> {
        let tag = match lane {
            Lane::Canary => CANARY_TAG,
            Lane::Stable => STABLE_TAG,
        };
        env.executable_refs().get(&String::from_str(&env, tag))
    }

    pub fn get_pq_pubkey(env: Env) -> BytesN<1312> {
        env.storage()
            .instance()
            .get(&DataKey::PqGuardianPubkey)
            .unwrap()
    }

    // ---- Internal helpers ----

    /// Deterministic 109-byte FIPS 204 preimage:
    /// `b"BSV1" (4) || action (1) || contract_id_str (56 ASCII) || proposal_id_be (8) || nonce_be (8) || target_wasm (32)`
    fn build_pq_message(
        env: &Env,
        action: u8,
        proposal_id: u64,
        nonce: u64,
        target_wasm: &BytesN<32>,
    ) -> Bytes {
        let mut msg = Bytes::new(env);
        msg.extend_from_array(b"BSV1");
        msg.push_back(action);

        let id_str = env.current_contract_address().to_string();
        let mut id_buf = [0u8; 56];
        id_str.copy_into_slice(&mut id_buf);
        msg.extend_from_array(&id_buf);

        msg.extend_from_array(&proposal_id.to_be_bytes());
        msg.extend_from_array(&nonce.to_be_bytes());
        msg.extend_from_array(&target_wasm.to_array());
        msg
    }

    fn require_admin(env: &Env, caller: &Address) -> Result<(), BeaconError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        if *caller != admin {
            return Err(BeaconError::Unauthorized);
        }
        caller.require_auth();
        Ok(())
    }

    /// Only the proposal currently staged on `canary` may be vetoed, aborted or promoted.
    fn require_active(
        store: &soroban_sdk::storage::Instance,
        proposal_id: u64,
    ) -> Result<(), BeaconError> {
        let active: u64 = store.get(&DataKey::ActiveProposalId).unwrap_or(0u64);
        if active != proposal_id {
            return Err(BeaconError::NotActiveProposal);
        }
        Ok(())
    }

    fn bump_refs(env: &Env) {
        let refs = env.executable_refs();
        let canary = String::from_str(env, CANARY_TAG);
        let stable = String::from_str(env, STABLE_TAG);
        if refs.has(&canary) {
            refs.extend_ttl(&canary, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
        if refs.has(&stable) {
            refs.extend_ttl(&stable, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }
}

#[cfg(test)]
mod test;
