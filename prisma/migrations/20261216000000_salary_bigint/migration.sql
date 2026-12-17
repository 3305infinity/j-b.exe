-- Widen every stored salary figure from int4 to int8.
--
-- ## Why
--
-- Extraction failed on a record whose computed monthly-INR figure was
-- 2,184,000,000 — past the int4 ceiling of 2,147,483,647. The write threw,
-- so the whole extraction was lost rather than the one field.
--
-- The immediate trigger was a false positive in salary extraction (fixed
-- separately), but the column width is a real limit regardless:
--
--   * salaryMin/salaryMax hold the figure in the SOURCE's currency. A
--     perfectly ordinary salary quoted in IDR, VND, COP or KRW passes
--     2.1 billion. 3,000,000,000 IDR/year is about USD 185k.
--   * monthlyInrMin/Max are those figures multiplied by an FX rate, so the
--     converted column needs strictly more headroom than its input.
--
-- ## Safety
--
-- ALTER TYPE int4 -> int8 is a widening conversion. Postgres rewrites the
-- table but every existing value, including NULL, maps exactly; there is no
-- rounding, truncation or loss. No value currently stored can fail to fit.
--
-- Written by hand rather than generated, for the reason given in
-- 20261213000000_opportunity_intelligence: `prisma migrate dev` proposes
-- dropping "Opportunity"."searchVector", a generated tsvector that is
-- deliberately absent from schema.prisma.
--
-- Reversible: see the down-migration at the foot of this file. Reversing is
-- only safe while no stored value exceeds the int4 range, which is why the
-- guard is written as a failing cast rather than a silent clamp.

/* -------------------------------------------------------------------------- */
/*                                Opportunity                                 */
/* -------------------------------------------------------------------------- */

ALTER TABLE "Opportunity"
  ALTER COLUMN "salaryMin" TYPE BIGINT,
  ALTER COLUMN "salaryMax" TYPE BIGINT;

/* -------------------------------------------------------------------------- */
/*                              JobIntelligence                               */
/* -------------------------------------------------------------------------- */

ALTER TABLE "JobIntelligence"
  ALTER COLUMN "salaryMin"     TYPE BIGINT,
  ALTER COLUMN "salaryMax"     TYPE BIGINT,
  ALTER COLUMN "monthlyInrMin" TYPE BIGINT,
  ALTER COLUMN "monthlyInrMax" TYPE BIGINT;

/* -------------------------------------------------------------------------- */
/*                                  Reversal                                  */
/* -------------------------------------------------------------------------- */
--
-- To reverse, run the statements below. They will FAIL rather than corrupt
-- data if any stored value is outside the int4 range — which is the correct
-- behaviour: narrowing is only safe when nothing would be lost, and a
-- silent clamp would turn a real salary into a wrong one.
--
--   ALTER TABLE "Opportunity"
--     ALTER COLUMN "salaryMin" TYPE INTEGER,
--     ALTER COLUMN "salaryMax" TYPE INTEGER;
--
--   ALTER TABLE "JobIntelligence"
--     ALTER COLUMN "salaryMin"     TYPE INTEGER,
--     ALTER COLUMN "salaryMax"     TYPE INTEGER,
--     ALTER COLUMN "monthlyInrMin" TYPE INTEGER,
--     ALTER COLUMN "monthlyInrMax" TYPE INTEGER;
