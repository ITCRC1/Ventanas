-- ============================================================================
-- Budget 2027: la version del Director, y enero parejo
-- 2026-12-14
-- ============================================================================
--
-- QUE PASO
--   El Director de Proyecto reviso el presupuesto 2027 y mando su version. El
--   cruce contra lo cargado dio solo $16,806 de diferencia, y el confirmo por
--   su cuenta que el diseno esquematico de DEHC ($117,068) se pago en 2026.
--
--   Tres cosas quedaron por corregir despues de cargarla:
--
--   1. La linea 6 Property Sale perdio su parqueo de -480,000. Es la unica con
--      kind = 'proceeds' (un INGRESO, presupuesto negativo) y la consulta del
--      recalculo filtraba kind = 'cost'. Se vio como «479,997 repartidos de
--      mas» en la reconciliacion.
--
--   2. La 0.4 Admin Fee tenia 11,250 en enero contra 3,750 de los demas meses.
--
--   3. El ARRASTRE: 42,957 de diciembre 2026 sin ejecutar. La vista los dibuja
--      en la primera semana de 2027 a proposito, para que no desaparezcan del
--      control. El owner pidio moverlos a enero 2028:
--      «enero debe quedar igual que los otros meses... el monto metelo en
--      Enero 2028».
--
-- QUE HACE ESTE SCRIPT
--   Deja el estado al que se llego el 14-dic: la linea 6 con su parqueo, enero
--   de la 0.4 parejo, y el arrastre de 2026 sumado al parqueo del 3-ene-2028.
--
-- ⚠️ (wbs_id, week_start) es UNICO. Las lineas del arrastre YA tienen celda el
--    3-ene-2028 —los saldos parqueados—, asi que hay que SUMAR al parqueo
--    existente, no mover la celda encima. El primer intento fallo por esto.
--
-- YA SE CORRIO EN PRODUCCION el 2026-12-14. Este archivo queda como registro;
-- correrlo de nuevo no hace dano (termina en ROLLBACK), pero tampoco hace
-- falta.
-- ============================================================================
BEGIN;

-- ── candado ────────────────────────────────────────────────────────────────
-- Este script NO es idempotente: el paso 3 SUMA 7,500 al parqueo de la 0.4.
-- Correrlo dos veces con COMMIT lo sumaria dos veces. Si el arrastre ya esta
-- en cero, es que ya se aplico y hay que parar.
DO $$
DECLARE arr numeric;
BEGIN
  SELECT COALESCE(SUM(planned_amount),0) INTO arr FROM schedule_cell
   WHERE week_start >= (SELECT cutoff_date FROM settings)
     AND week_start <  DATE '2027-01-01';
  IF arr = 0 THEN
    RAISE EXCEPTION 'YA SE APLICO: el arrastre ya esta en cero. No correr de nuevo.';
  END IF;
END $$;

-- 1 · el parqueo de la linea 6 Property Sale
INSERT INTO schedule_cell (wbs_id, week_start, planned_amount, state_id, note)
SELECT id, DATE '2028-01-03', -480000.00, 1,
       'Ingreso por venta de lote, a revisar con el director'
  FROM wbs_item WHERE wbs_code = '6'
    ON CONFLICT (wbs_id, week_start) DO UPDATE SET planned_amount = -480000.00;

-- 2 · el arrastre de diciembre 2026, al parqueo de enero 2028
INSERT INTO schedule_cell (wbs_id, week_start, planned_amount, state_id, note)
SELECT s.wbs_id, DATE '2028-01-03', s.planned_amount, 1,
       'Arrastre de 2026, a revisar con el director'
  FROM schedule_cell s
 WHERE s.week_start >= (SELECT cutoff_date FROM settings)
   AND s.week_start <  DATE '2027-01-01'
   AND COALESCE(s.planned_amount,0) <> 0
    ON CONFLICT (wbs_id, week_start)
    DO UPDATE SET planned_amount =
         COALESCE(schedule_cell.planned_amount,0) + EXCLUDED.planned_amount;

DELETE FROM schedule_cell
 WHERE week_start >= (SELECT cutoff_date FROM settings)
   AND week_start <  DATE '2027-01-01'
   AND COALESCE(planned_amount,0) <> 0;

-- 3 · la 0.4 Admin Fee: enero igual que los demas meses
UPDATE schedule_cell SET planned_amount = 3750.00
 WHERE wbs_id = (SELECT id FROM wbs_item WHERE wbs_code='0.4')
   AND week_start = DATE '2027-01-04';

DELETE FROM schedule_cell
 WHERE wbs_id = (SELECT id FROM wbs_item WHERE wbs_code='0.4')
   AND week_start = DATE '2027-01-25';

INSERT INTO schedule_cell (wbs_id, week_start, planned_amount, state_id, note)
SELECT id, DATE '2028-01-03', 7500.00, 1,
       'Exceso de enero 2027, a revisar con el director'
  FROM wbs_item WHERE wbs_code='0.4'
    ON CONFLICT (wbs_id, week_start)
    DO UPDATE SET planned_amount = COALESCE(schedule_cell.planned_amount,0) + 7500.00;

-- ── se verifica solo ────────────────────────────────────────────────────────
DO $$
DECLARE arr numeric; ene numeric; feb numeric; falta numeric;
BEGIN
  SELECT COALESCE(SUM(planned_amount),0) INTO arr FROM schedule_cell
   WHERE week_start >= (SELECT cutoff_date FROM settings)
     AND week_start <  DATE '2027-01-01';
  SELECT COALESCE(SUM(s.planned_amount),0) INTO ene FROM schedule_cell s
    JOIN wbs_item w ON w.id = s.wbs_id WHERE w.wbs_code = '0.4'
     AND s.week_start BETWEEN DATE '2027-01-01' AND DATE '2027-01-31';
  SELECT COALESCE(SUM(s.planned_amount),0) INTO feb FROM schedule_cell s
    JOIN wbs_item w ON w.id = s.wbs_id WHERE w.wbs_code = '0.4'
     AND s.week_start BETWEEN DATE '2027-02-01' AND DATE '2027-02-28';
  SELECT ROUND((SELECT SUM(budget_revised) FROM v_wbs_financials
                 WHERE kind <> 'section_header')
             - (SELECT COALESCE(SUM(planned_amount),0) FROM schedule_cell), 2)
    INTO falta;
  RAISE NOTICE 'arrastre=%  0.4 ene=%  0.4 feb=%  sin repartir=%', arr, ene, feb, falta;
  IF arr <> 0 THEN
    RAISE EXCEPTION 'el arrastre deberia quedar en 0 y quedo en %', arr;
  END IF;
  IF ene <> feb THEN
    RAISE EXCEPTION 'enero (%) no quedo igual que febrero (%)', ene, feb;
  END IF;
  IF ABS(falta) > 10 THEN
    RAISE EXCEPTION 'la reconciliacion deberia quedar en centavos y quedo en %', falta;
  END IF;
END $$;

ROLLBACK;  -- cambiar por COMMIT; para que quede
