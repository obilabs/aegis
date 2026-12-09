-- 102: hash the audit payload as UTF-8 bytes.
--
-- audit_log_record_hash() turned the canonical payload into bytes with
-- `::bytea`. That cast reads its input in bytea escape format, where a
-- backslash starts an escape sequence, so a payload containing a backslash
-- either failed the insert ("invalid input syntax for type bytea") or hashed
-- different bytes from the text. JSON values written as text escape every
-- double quote and backslash, so any audit row whose values contained one
-- could not be written.
--
-- convert_to(payload, 'UTF8') gives the text's own bytes. For every payload
-- without a backslash those are exactly the bytes the old cast produced, so
-- every row already in the chain hashes to the same value and still verifies.
-- Rows containing a backslash could never be inserted, so none exist to
-- re-check. hash_version stays 1: the canonical payload is unchanged.

CREATE OR REPLACE FUNCTION public.audit_log_record_hash(r public.audit_log)
RETURNS varchar(64)
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF COALESCE(r.hash_version, 1) <> 1 THEN
    RAISE EXCEPTION 'audit_log: no canonical payload for hash_version % (row id=%)',
      r.hash_version, r.id
      USING ERRCODE = 'feature_not_supported';
  END IF;
  RETURN encode(sha256(convert_to(public.audit_log_canonical_payload_v1(r), 'UTF8')), 'hex');
END $$;
