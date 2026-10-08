import { randomUUID } from 'node:crypto';
import { HttpError } from './errors.mjs';

const speciesValues = ['Cachorro', 'Gato', 'Outro'];
const selection = `p.*, t.name AS tutor_name, t.phone AS tutor_phone, t.active AS tutor_active,
  (SELECT count(*) FROM appointments a WHERE a.pet_id = p.id AND a.status IN ('agendado','confirmado')) AS active_appointments`;
const from = 'FROM pets p JOIN tutors t ON t.id = p.tutor_id';
const mapPet = row => ({ id: row.id, name: row.name, species: row.species, breed: row.breed, age: row.age, notes: row.notes,
  tutorId: row.tutor_id, tutorName: row.tutor_name, tutorPhone: row.tutor_phone, tutorActive: Boolean(row.tutor_active),
  active: Boolean(row.active), activeAppointments: row.active_appointments, createdAt: row.created_at, updatedAt: row.updated_at });

function validate(input) {
  const fields = ['name', 'species', 'breed', 'age', 'notes', 'tutorId'];
  if (Object.keys(input).some(key => !fields.includes(key))) throw new HttpError(400, 'INVALID_INPUT', 'Campo não permitido no cadastro de pet.');
  const result = {};
  for (const field of fields) {
    if (typeof (input[field] ?? '') !== 'string') throw new HttpError(400, 'INVALID_INPUT', `O campo ${field} deve ser texto.`);
    result[field] = (input[field] ?? '').trim();
  }
  if (!result.name || result.name.length > 100) throw new HttpError(400, 'INVALID_NAME', 'Informe um nome de pet entre 1 e 100 caracteres.');
  if (!speciesValues.includes(result.species)) throw new HttpError(400, 'INVALID_SPECIES', 'Selecione Cachorro, Gato ou Outro.');
  if (!result.tutorId || result.tutorId.length > 128) throw new HttpError(400, 'INVALID_TUTOR', 'Selecione um tutor cadastrado.');
  if (result.breed.length > 100 || result.age.length > 40 || result.notes.length > 2000) throw new HttpError(400, 'INVALID_INPUT', 'Limites: raça 100, idade 40 e observações 2000 caracteres.');
  return result;
}

export function createPets(db) {
  function find(id) {
    const row = db.prepare(`SELECT ${selection} ${from} WHERE p.id = ?`).get(id);
    if (!row) throw new HttpError(404, 'PET_NOT_FOUND', 'Pet não encontrado.');
    return mapPet(row);
  }
  function activeTutor(id) {
    const tutor = db.prepare('SELECT id, name, active FROM tutors WHERE id = ?').get(id);
    if (!tutor) throw new HttpError(400, 'INVALID_TUTOR', 'O tutor selecionado não existe.');
    if (!tutor.active) throw new HttpError(409, 'TUTOR_INACTIVE', 'Selecione um tutor ativo para receber o pet.');
    return tutor;
  }
  function editable(pet) {
    if (!pet.active) throw new HttpError(409, 'PET_INACTIVE', 'O pet está inativo e não pode ser alterado.');
  }
  function write(operation) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = operation(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function history(petId, previous, tutor, employee, event) {
    db.prepare(`INSERT INTO pet_tutor_history (pet_id, previous_tutor_id, tutor_id, previous_tutor_name, tutor_name, employee_id, employee_name, event)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(petId, previous?.tutorId ?? null, tutor.id, previous?.tutorName ?? null, tutor.name, employee.id, employee.name, event);
  }
  return {
    list(query) {
      const status = query.get('status') ?? 'active', species = query.get('species') ?? '', tutorId = query.get('tutorId') ?? '';
      const search = (query.get('q') ?? '').trim(), pageText = query.get('page') ?? '1', limitText = query.get('limit') ?? '30';
      if (!['active', 'inactive', 'all'].includes(status) || (species && !speciesValues.includes(species)) || search.length > 100 || tutorId.length > 128 || !/^\d+$/.test(pageText) || !/^\d+$/.test(limitText)) throw new HttpError(400, 'INVALID_QUERY', 'Filtros de pets inválidos.');
      const page = Number(pageText), limit = Number(limitText);
      if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 || limit < 1 || limit > 100) throw new HttpError(400, 'INVALID_QUERY', 'Paginação inválida. O limite máximo é 100.');
      const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
      const where = `WHERE (? = 'all' OR p.active = ?) AND (? = '' OR p.species = ?) AND (? = '' OR p.tutor_id = ?)
        AND (p.name LIKE ? ESCAPE '\\' OR p.breed LIKE ? ESCAPE '\\' OR t.name LIKE ? ESCAPE '\\')`;
      const args = [status, status === 'inactive' ? 0 : 1, species, species, tutorId, tutorId, pattern, pattern, pattern];
      const total = db.prepare(`SELECT count(*) AS total ${from} ${where}`).get(...args).total;
      const items = db.prepare(`SELECT ${selection} ${from} ${where} ORDER BY p.name COLLATE NOCASE, p.id LIMIT ? OFFSET ?`).all(...args, limit, (page - 1) * limit).map(mapPet);
      return { items, total, page, limit };
    },
    detail(id) {
      const pet = find(id);
      const tutorHistory = db.prepare(`SELECT id, previous_tutor_id AS previousTutorId, tutor_id AS tutorId,
        previous_tutor_name AS previousTutorName, tutor_name AS tutorName, employee_id AS employeeId,
        employee_name AS employeeName, event, occurred_at AS occurredAt FROM pet_tutor_history WHERE pet_id = ? ORDER BY id DESC`).all(id);
      return { ...pet, tutorHistory };
    },
    create(input, employee) {
      const value = validate(input);
      return write(() => {
        const tutor = activeTutor(value.tutorId), id = randomUUID();
        db.prepare('INSERT INTO pets (id,name,species,breed,tutor_id,age,notes) VALUES (?,?,?,?,?,?,?)').run(id, value.name, value.species, value.breed, tutor.id, value.age, value.notes);
        history(id, null, tutor, employee, 'cadastro');
        return find(id);
      });
    },
    update(id, input) {
      const value = validate(input);
      return write(() => {
        const pet = find(id); editable(pet);
        // Separar transferência da edição impede que uma tela antiga desfaça uma troca de tutor.
        if (value.tutorId !== pet.tutorId) throw new HttpError(409, 'TUTOR_CHANGED', 'O responsável mudou. Reabra o cadastro; use Trocar tutor para transferir o pet.');
        db.prepare('UPDATE pets SET name = ?, species = ?, breed = ?, age = ?, notes = ? WHERE id = ?').run(value.name, value.species, value.breed, value.age, value.notes, id);
        return find(id);
      });
    },
    transfer(id, input, employee) {
      if (Object.keys(input).some(key => !['tutorId', 'expectedTutorId'].includes(key)) ||
        !['tutorId', 'expectedTutorId'].every(key => typeof input[key] === 'string' && input[key].length > 0 && input[key].length <= 128)) {
        throw new HttpError(400, 'INVALID_INPUT', 'Informe o novo tutor e o responsável anterior esperado.');
      }
      return write(() => {
        const pet = find(id); editable(pet);
        if (pet.tutorId !== input.expectedTutorId) throw new HttpError(409, 'TUTOR_CHANGED', 'Outro funcionário já alterou o responsável. Atualize a consulta antes de transferir.');
        if (pet.tutorId === input.tutorId) throw new HttpError(409, 'SAME_TUTOR', 'Escolha um tutor diferente do atual.');
        const tutor = activeTutor(input.tutorId);
        db.prepare('UPDATE pets SET tutor_id = ? WHERE id = ?').run(tutor.id, id);
        history(id, pet, tutor, employee, 'transferencia');
        return find(id);
      });
    },
    deactivate(id) {
      return write(() => {
        find(id);
        db.prepare('UPDATE pets SET active = 0 WHERE id = ?').run(id);
        return find(id);
      });
    },
  };
}
