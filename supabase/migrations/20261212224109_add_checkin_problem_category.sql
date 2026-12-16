-- Store the structured Check In problem reason separately from free-form notes.
ALTER TABLE public.paquetes_checkin
  ADD COLUMN IF NOT EXISTS problema_categoria text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'paquetes_checkin_problema_categoria_check'
      AND conrelid = 'public.paquetes_checkin'::regclass
  ) THEN
    ALTER TABLE public.paquetes_checkin
      ADD CONSTRAINT paquetes_checkin_problema_categoria_check
      CHECK (problema_categoria IS NULL OR problema_categoria IN (
        'damage',
        'no_address',
        'unknown_name',
        'no_name',
        'unknown_carrier',
        'other'
      ));
  END IF;
END $$;
