-- The form of a reply that failed, as JSON: status, field names, types and
-- sizes (src/reply-record.ts). Like the rest of the call log, it holds no words.
ALTER TABLE calls ADD COLUMN reply TEXT;
