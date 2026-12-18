-- Progress through the first-run guide. Nullable and additive: existing rows are untouched.
ALTER TABLE "User" ADD COLUMN "onboarding" JSONB;
