-- Per-provider saved credentials: { groq: {apiKeyEncrypted, apiKeyHint, model, baseUrl}, ... }
-- Lets users keep several providers configured at once and switch without
-- re-entering keys. Values are AES-256-GCM ciphertexts; never sent to clients.
ALTER TABLE "Settings" ADD COLUMN "aiProviderConfigs" JSONB;
--
