#![no_std]

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, Address, Env, String};

const MAX_SAFE_FEE_BPS: u32 = 500; // 5.00% safety invariant ceiling
const FEE_BPS: u32 = 15; // v2-healthy: lowers fee from 0.25% -> 0.15%
const VERSION: u32 = 2;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    InvalidAmount = 1,
    InsufficientBalance = 2,
    FeeInvariantViolation = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultInfo {
    pub name: String,
    pub version: u32,
    pub fee_bps: u32,
    pub healthy: bool,
    pub total_deposited: i128,
    pub depositors: u32,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Name,
    Owner,
    TotalDeposited,
    DepositorCount,
    Balance(Address),
}

#[contract]
pub struct FleetVault;

#[contractimpl]
impl FleetVault {
    pub fn __constructor(env: Env, name: String, owner: Address) {
        env.storage().instance().set(&DataKey::Name, &name);
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage()
            .instance()
            .set(&DataKey::TotalDeposited, &0i128);
        env.storage()
            .instance()
            .set(&DataKey::DepositorCount, &0u32);
    }

    pub fn deposit(env: Env, user: Address, amount: i128) -> Result<i128, VaultError> {
        user.require_auth();
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        let key = DataKey::Balance(user);
        let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if prev == 0 {
            let count: u32 = env
                .storage()
                .instance()
                .get(&DataKey::DepositorCount)
                .unwrap_or(0);
            env.storage()
                .instance()
                .set(&DataKey::DepositorCount, &(count + 1));
        }
        let next = prev + amount;
        env.storage().persistent().set(&key, &next);

        let total: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalDeposited)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&DataKey::TotalDeposited, &(total + amount));
        Ok(next)
    }

    pub fn withdraw(env: Env, user: Address, amount: i128) -> Result<i128, VaultError> {
        user.require_auth();
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        let key = DataKey::Balance(user);
        let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if amount > prev {
            return Err(VaultError::InsufficientBalance);
        }
        let next = prev - amount;
        env.storage().persistent().set(&key, &next);

        let total: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalDeposited)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&DataKey::TotalDeposited, &(total - amount));
        let fee = (amount * (FEE_BPS as i128)) / 10_000;
        Ok(amount - fee)
    }

    pub fn balance_of(env: Env, user: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(user))
            .unwrap_or(0)
    }

    pub fn version(_env: Env) -> u32 {
        VERSION
    }

    pub fn fee_bps(_env: Env) -> u32 {
        FEE_BPS
    }

    pub fn health_check(_env: Env) -> bool {
        FEE_BPS <= MAX_SAFE_FEE_BPS
    }

    pub fn info(env: Env) -> VaultInfo {
        VaultInfo {
            name: env
                .storage()
                .instance()
                .get(&DataKey::Name)
                .unwrap_or_else(|| String::from_str(&env, "vault")),
            version: VERSION,
            fee_bps: FEE_BPS,
            healthy: FEE_BPS <= MAX_SAFE_FEE_BPS,
            total_deposited: env
                .storage()
                .instance()
                .get(&DataKey::TotalDeposited)
                .unwrap_or(0),
            depositors: env
                .storage()
                .instance()
                .get(&DataKey::DepositorCount)
                .unwrap_or(0),
        }
    }
}
