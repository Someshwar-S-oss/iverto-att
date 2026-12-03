-- Additive only: one defaulted column on employees. No existing row or column changes.
ALTER TABLE "employees" ADD COLUMN "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];
