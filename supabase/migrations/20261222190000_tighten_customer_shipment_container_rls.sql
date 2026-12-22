-- Remove permissive policies that allow broad anonymous/authenticated access.
-- Existing role-scoped administrator and staff policies are intentionally kept.

DROP POLICY IF EXISTS "insert_numero_cliente" ON public.numero_cliente;
DROP POLICY IF EXISTS "numero_cliente_public_insert" ON public.numero_cliente;
DROP POLICY IF EXISTS "numero_cliente_public_select" ON public.numero_cliente;
DROP POLICY IF EXISTS "permitir_insert_numero_cliente" ON public.numero_cliente;
DROP POLICY IF EXISTS "permitir_select_numero_cliente" ON public.numero_cliente;
DROP POLICY IF EXISTS "permitir_update_numero_cliente" ON public.numero_cliente;

-- The shared staff panel creates and edits customer profiles. Keep those
-- operations for authenticated staff only; customer deletion remains admin-only.
CREATE POLICY numero_cliente_staff_insert
  ON public.numero_cliente
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_personal());

CREATE POLICY numero_cliente_staff_update
  ON public.numero_cliente
  FOR UPDATE
  TO authenticated
  USING (public.is_personal())
  WITH CHECK (public.is_personal());

DROP POLICY IF EXISTS "Enable insert for authenticated users only" ON public.paquetes_registro;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.paquetes_registro;

DROP POLICY IF EXISTS "Enable insert for authenticated users only" ON public.paquetes_checkin;

DROP POLICY IF EXISTS "Allow all for authenticated users" ON public.contenedores;
DROP POLICY IF EXISTS "Enable insert for authenticated users only" ON public.contenedores;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.contenedores;

DROP POLICY IF EXISTS "Enable insert for authenticated users only" ON public.contenedor_paquetes;

-- There was no narrow contenedores policy in production. Staff and admins need
-- their existing operational access; customers and anonymous users do not.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'contenedores'
      AND policyname = 'containers_staff_admin_all'
  ) THEN
    CREATE POLICY containers_staff_admin_all
      ON public.contenedores
      FOR ALL
      TO authenticated
      USING (public.is_admin() OR public.is_personal())
      WITH CHECK (public.is_admin() OR public.is_personal());
  END IF;
END;
$$;
