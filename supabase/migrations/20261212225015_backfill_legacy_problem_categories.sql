-- These six rows predate problema_categoria and contain only legacy free-form notes.
-- Update only the exact rows reviewed and authorized for this backfill.
DO $$
DECLARE
  updated_count integer;
BEGIN
  UPDATE public.paquetes_checkin
  SET problema_categoria = 'other'
  WHERE id IN (
    'ae4469c0-7a67-4234-923e-c09cea8e58c6',
    '9310a4d0-53aa-45aa-95f5-3d887629d38a',
    '31119430-90bc-4e54-8a11-69290ce670b4',
    '3358ea20-d33e-4378-a5d2-d3eda03bd665',
    '16fca795-8336-4b6d-b11d-b349dde15682',
    '92380d04-11a5-42e9-92a0-7d8cda111943'
  )
    AND problema = true
    AND problema_categoria IS NULL;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  IF updated_count <> 6 THEN
    RAISE EXCEPTION 'Expected to backfill exactly 6 legacy problem rows, but updated %', updated_count;
  END IF;
END $$;
