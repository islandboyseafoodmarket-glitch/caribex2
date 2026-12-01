ALTER TABLE public.ferry_manifest_entries
  ADD COLUMN IF NOT EXISTS email_status text NOT NULL DEFAULT 'not_sent',
  ADD COLUMN IF NOT EXISTS email_sent_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS email_error text;

UPDATE public.ferry_manifest_entries
SET email_status = CASE
  WHEN numero_reserva IS NULL THEN 'not_sent'
  ELSE 'unknown'
END
WHERE email_status = 'not_sent';

ALTER TABLE public.ferry_manifest_entries
  DROP CONSTRAINT IF EXISTS ferry_manifest_entries_email_status_check;

ALTER TABLE public.ferry_manifest_entries
  ADD CONSTRAINT ferry_manifest_entries_email_status_check
  CHECK (email_status IN ('not_sent', 'sent', 'no_email', 'failed', 'not_applicable', 'unknown));
