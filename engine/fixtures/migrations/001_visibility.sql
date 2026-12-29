-- V1 uses 0 for draft and 1 for listed.
-- V2 reserves 0 for archived, 1 for draft and 2 for listed.
UPDATE products SET visibility = visibility + 1;
