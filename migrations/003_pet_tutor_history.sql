CREATE TABLE pet_tutor_history (
  id INTEGER PRIMARY KEY,
  pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE RESTRICT,
  previous_tutor_id TEXT REFERENCES tutors(id) ON DELETE RESTRICT,
  tutor_id TEXT NOT NULL REFERENCES tutors(id) ON DELETE RESTRICT,
  previous_tutor_name TEXT,
  tutor_name TEXT NOT NULL,
  employee_id TEXT REFERENCES employees(id) ON DELETE RESTRICT,
  employee_name TEXT,
  event TEXT NOT NULL CHECK (event IN ('cadastro', 'transferencia', 'migracao')),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((event = 'transferencia' AND previous_tutor_id IS NOT NULL AND previous_tutor_id <> tutor_id)
    OR (event IN ('cadastro', 'migracao') AND previous_tutor_id IS NULL)),
  CHECK (event = 'migracao' OR employee_id IS NOT NULL)
) STRICT;
CREATE INDEX idx_pet_history_pet ON pet_tutor_history(pet_id, id);
CREATE INDEX idx_pet_history_previous ON pet_tutor_history(previous_tutor_id);
CREATE INDEX idx_pet_history_tutor ON pet_tutor_history(tutor_id);
CREATE INDEX idx_pet_history_employee ON pet_tutor_history(employee_id);

-- Registra somente o vínculo conhecido na migração, sem inventar transferências antigas.
INSERT INTO pet_tutor_history (pet_id, tutor_id, tutor_name, event)
SELECT p.id, p.tutor_id, t.name, 'migracao' FROM pets p JOIN tutors t ON t.id = p.tutor_id;
