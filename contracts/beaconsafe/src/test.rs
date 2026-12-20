#![cfg(test)]

extern crate std;

use ml_dsa::{Keypair, MlDsa44, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    Address, BytesN, Env, IntoVal, String, Symbol,
};

use crate::{
    BeaconError, BeaconSafe, BeaconSafeClient, Lane, ProposalStatus, PQ_ACTION_UNPAUSE,
    PQ_ACTION_VETO, PQ_CONTEXT,
};

const VAULT_V1_WASM: &[u8] = include_bytes!("../../../target/wasm32v1-none/release/vault_v1.wasm");
const VAULT_V2_HEALTHY_WASM: &[u8] =
    include_bytes!("../../../target/wasm32v1-none/release/vault_v2_healthy.wasm");
const VAULT_V2_BUGGY_WASM: &[u8] =
    include_bytes!("../../../target/wasm32v1-none/release/vault_v2_buggy.wasm");

fn build_msg_bytes(
    contract_id: &Address,
    action: u8,
    proposal_id: u64,
    nonce: u64,
    target_wasm: &BytesN<32>,
) -> [u8; 109] {
    let mut out = [0u8; 109];
    out[0..4].copy_from_slice(b"BSV1");
    out[4] = action;
    let id_str = contract_id.to_string();
    let mut id_buf = [0u8; 56];
    id_str.copy_into_slice(&mut id_buf);
    out[5..61].copy_from_slice(&id_buf);
    out[61..69].copy_from_slice(&proposal_id.to_be_bytes());
    out[69..77].copy_from_slice(&nonce.to_be_bytes());
    out[77..109].copy_from_slice(&target_wasm.to_array());
    out
}

fn pq_keypair() -> (SigningKey<MlDsa44>, [u8; 1312]) {
    let seed = [42u8; 32].into();
    let kp = SigningKey::<MlDsa44>::from_seed(&seed);
    let pk_encoded = kp.verifying_key().encode();
    let mut pk = [0u8; 1312];
    pk.copy_from_slice(pk_encoded.as_slice());
    (kp, pk)
}

fn sign_pq(
    env: &Env,
    kp: &SigningKey<MlDsa44>,
    contract_id: &Address,
    action: u8,
    proposal_id: u64,
    nonce: u64,
    target_wasm: &BytesN<32>,
    ctx: &[u8],
) -> BytesN<2420> {
    let msg = build_msg_bytes(contract_id, action, proposal_id, nonce, target_wasm);
    let sig = kp.expanded_key().sign_deterministic(&msg, ctx).expect("sign ml-dsa-44");
    let enc = sig.encode();
    let mut raw = [0u8; 2420];
    raw.copy_from_slice(enc.as_slice());
    BytesN::from_array(env, &raw)
}

fn setup<'a>() -> (
    Env,
    BeaconSafeClient<'a>,
    Address,
    Address,
    Address,
    SigningKey<MlDsa44>,
    BytesN<32>,
    BytesN<32>,
    BytesN<32>,
    Address,
    [Address; 3],
) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_800_000_000;
    });

    let admin = Address::generate(&env);
    let user = Address::generate(&env);
    let (kp, pk_raw) = pq_keypair();
    let pk = BytesN::from_array(&env, &pk_raw);

    let v1_hash = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
    let v2_ok_hash = env.deployer().upload_contract_wasm(VAULT_V2_HEALTHY_WASM);
    let v2_bad_hash = env.deployer().upload_contract_wasm(VAULT_V2_BUGGY_WASM);

    let beacon_id = env.register(BeaconSafe, (&admin, 60u64, &v1_hash, &pk));
    let client = BeaconSafeClient::new(&env, &beacon_id);

    let canary = client.deploy_vault(
        &admin,
        &Lane::Canary,
        &BytesN::from_array(&env, &[1u8; 32]),
        &String::from_str(&env, "canary-01"),
        &admin,
    );
    let p1 = client.deploy_vault(
        &admin,
        &Lane::Stable,
        &BytesN::from_array(&env, &[2u8; 32]),
        &String::from_str(&env, "prod-alpha"),
        &admin,
    );
    let p2 = client.deploy_vault(
        &admin,
        &Lane::Stable,
        &BytesN::from_array(&env, &[3u8; 32]),
        &String::from_str(&env, "prod-beta"),
        &admin,
    );
    let p3 = client.deploy_vault(
        &admin,
        &Lane::Stable,
        &BytesN::from_array(&env, &[4u8; 32]),
        &String::from_str(&env, "prod-gamma"),
        &admin,
    );

    // Seed real deposits across all 4 follower vaults.
    for (addr, amt) in [(&canary, 1000i128), (&p1, 2500), (&p2, 5000), (&p3, 10000)] {
        let _: i128 = env.invoke_contract(
            addr,
            &Symbol::new(&env, "deposit"),
            (&user, amt).into_val(&env),
        );
    }

    (
        env,
        client,
        beacon_id,
        admin,
        user,
        kp,
        v1_hash,
        v2_ok_hash,
        v2_bad_hash,
        canary,
        [p1, p2, p3],
    )
}

fn vault_ver(env: &Env, addr: &Address) -> u32 {
    env.invoke_contract(addr, &Symbol::new(env, "version"), ().into_val(env))
}

fn vault_fee(env: &Env, addr: &Address) -> u32 {
    env.invoke_contract(addr, &Symbol::new(env, "fee_bps"), ().into_val(env))
}

fn vault_healthy(env: &Env, addr: &Address) -> bool {
    env.invoke_contract(addr, &Symbol::new(env, "health_check"), ().into_val(env))
}

fn vault_bal(env: &Env, addr: &Address, user: &Address) -> i128 {
    env.invoke_contract(addr, &Symbol::new(env, "balance_of"), (user,).into_val(env))
}

#[test]
fn full_canary_isolation_pq_veto_timelock_promote_and_rollback() {
    let (env, client, beacon_id, admin, user, kp, v1, v2_ok, v2_bad, canary, prods) = setup();

    // 0. Baseline: all 4 vaults run v1, 25 bps, healthy.
    assert_eq!(vault_ver(&env, &canary), 1);
    for p in &prods {
        assert_eq!(vault_ver(&env, p), 1);
        assert_eq!(vault_fee(&env, p), 25);
        assert!(vault_healthy(&env, p));
    }

    // 1. Propose buggy v2 onto CANARY lane ONLY.
    let prop1 = client.propose_canary_upgrade(
        &admin,
        &v2_bad,
        &String::from_str(&env, "v2-buggy"),
    );
    assert_eq!(prop1, 1);

    // Canary fails invariant check; ALL 3 production vaults stay untouched on v1!
    assert_eq!(vault_ver(&env, &canary), 2);
    assert_eq!(vault_fee(&env, &canary), 9500);
    assert!(!vault_healthy(&env, &canary));
    for p in &prods {
        assert_eq!(vault_ver(&env, p), 1);
        assert_eq!(vault_fee(&env, p), 25);
        assert!(vault_healthy(&env, p));
    }

    // 2. Real FIPS 204 ML-DSA-44 post-quantum guardian veto heals canary & locks admin.
    let veto_sig = sign_pq(&env, &kp, &beacon_id, PQ_ACTION_VETO, prop1, 0, &v1, PQ_CONTEXT);
    client.veto_canary_pq(&prop1, &0, &veto_sig);

    let st = client.get_state();
    assert!(st.paused);
    assert!(st.pq_locked);
    assert_eq!(st.pq_nonce, 1);
    assert_eq!(client.get_proposal(&prop1).unwrap().status, ProposalStatus::VetoedByPq);
    assert_eq!(vault_ver(&env, &canary), 1);
    assert!(vault_healthy(&env, &canary));
    assert_eq!(vault_bal(&env, &canary, &user), 1000);

    // 3. Compromised Ed25519 admin CANNOT clear a PQ lock!
    assert_eq!(client.try_unpause_admin(&admin), Err(Ok(BeaconError::PqLockActive)));
    assert_eq!(
        client.try_propose_canary_upgrade(&admin, &v2_ok, &String::from_str(&env, "blocked")),
        Err(Ok(BeaconError::Paused))
    );

    // 4. Replaying nonce 0 fails.
    let replay = client.try_unpause_pq(&0, &veto_sig);
    assert_eq!(replay, Err(Ok(BeaconError::InvalidNonce)));

    // 5. PQ guardian unpauses with fresh nonce 1.
    let unpause_sig = sign_pq(&env, &kp, &beacon_id, PQ_ACTION_UNPAUSE, 0, 1, &v1, PQ_CONTEXT);
    client.unpause_pq(&1, &unpause_sig);
    assert!(!client.get_state().paused);
    assert!(!client.get_state().pq_locked);

    // 6. Propose healthy v2 onto canary.
    let prop2 = client.propose_canary_upgrade(
        &admin,
        &v2_ok,
        &String::from_str(&env, "v2-healthy"),
    );
    assert_eq!(vault_ver(&env, &canary), 2);
    assert_eq!(vault_fee(&env, &canary), 15);
    assert!(vault_healthy(&env, &canary));
    assert_eq!(vault_ver(&env, &prods[0]), 1);

    // 7. Timelock enforces delay before promoting stable fleet.
    assert_eq!(
        client.try_promote_to_stable(&admin, &prop2),
        Err(Ok(BeaconError::TimelockActive))
    );

    env.ledger().with_mut(|li| {
        li.timestamp += 60;
    });
    client.promote_to_stable(&admin, &prop2);
    assert_eq!(client.get_proposal(&prop2).unwrap().status, ProposalStatus::Promoted);

    // ALL 3 production vaults atomically switched to v2-healthy with balances preserved!
    let expected_bals = [2500i128, 5000, 10000];
    for (p, bal) in prods.iter().zip(expected_bals.iter()) {
        assert_eq!(vault_ver(&env, p), 2);
        assert_eq!(vault_fee(&env, p), 15);
        assert!(vault_healthy(&env, p));
        assert_eq!(vault_bal(&env, p, &user), *bal);
    }

    // 8. Emergency 1-tx atomic rollback reverts ALL 3 prod vaults + canary back to v1!
    let reverted = client.emergency_rollback_stable(&admin);
    assert_eq!(reverted, v1);
    assert_eq!(vault_ver(&env, &canary), 1);
    for (p, bal) in prods.iter().zip(expected_bals.iter()) {
        assert_eq!(vault_ver(&env, p), 1);
        assert_eq!(vault_fee(&env, p), 25);
        assert!(vault_healthy(&env, p));
        assert_eq!(vault_bal(&env, p, &user), *bal);
    }
}

#[test]
#[should_panic]
fn forged_pq_signature_with_wrong_context_traps() {
    let (env, client, beacon_id, admin, _user, kp, v1, _v2_ok, v2_bad, _canary, _prods) = setup();
    let prop1 = client.propose_canary_upgrade(
        &admin,
        &v2_bad,
        &String::from_str(&env, "v2-buggy"),
    );
    // Signed with empty context instead of domain-separated PQ_CONTEXT -> must trap!
    let bad_sig = sign_pq(&env, &kp, &beacon_id, PQ_ACTION_VETO, prop1, 0, &v1, b"");
    client.veto_canary_pq(&prop1, &0, &bad_sig);
}
