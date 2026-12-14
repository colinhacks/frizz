// Import before the Worker scripts. A test must not read its operator's local configuration.
process.env.CLOUDFLARE_ACCOUNT_ID = "1".repeat(32)
process.env.FRIZZ_CLAIMS_NAMESPACE_ID = "2".repeat(32)
process.env.FRIZZ_CLAIMS_DATABASE_ID = "33333333-3333-4333-8333-333333333333"
process.env.FRIZZ_WATCHED_CLAIM = "mapleworks"
