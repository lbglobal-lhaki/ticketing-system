-- Cargo customs declaration (Bhutan Customs): itemised goods + signed declaration.
ALTER TABLE "CargoSubmission" ADD COLUMN "goodsItems" JSONB;
ALTER TABLE "CargoSubmission" ADD COLUMN "declaration" JSONB;
