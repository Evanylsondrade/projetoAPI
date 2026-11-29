import { randomUUID } from 'node:crypto';
import { HttpError } from './errors.mjs';

function validate(input) {
  const { name, priceCents, durationMinutes, description = '' } = input;
  if (Object.keys(input).some(key => !['name', 'priceCents', 'durationMinutes', 'description'].includes(key))) {
    throw new HttpError(400, 'INVALID_INPUT', 'Há um campo desconhecido no serviço.');
  }
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100) {
    throw new HttpError(400, 'INVALID_NAME', 'Informe um nome entre 2 e 100 caracteres.');
  }
  if (!Number.isSafeInteger(priceCents) || priceCents < 0) {
    throw new HttpError(400, 'INVALID_PRICE', 'Informe um preço válido em centavos.');
  }
  if (!Number.isSafeInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
    throw new HttpError(400, 'INVALID_DURATION', 'A duração deve ser de 1 a 1.440 minutos.');
  }
  if (typeof description !== 'string' || description.trim().length > 1000) {
    throw new HttpError(400, 'INVALID_DESCRIPTION', 'A descrição deve ter até 1.000 caracteres.');
  }
  return [name.trim(), priceCents, durationMinutes, description.trim()];
}

function toService(row) {
  return {
    id: row.id, name: row.name, priceCents: row.price_cents,
    durationMinutes: row.duration_minutes, description: row.description,
    active: Boolean(row.active),
  };
}

export function createServices(db) {
  function detail(id) {
    const row = db.prepare('SELECT * FROM services WHERE id = ?').get(id);
    if (!row) throw new HttpError(404, 'SERVICE_NOT_FOUND', 'Serviço não encontrado.');
    return toService(row);
  }

  return {
    detail,
    list(query) {
      const status = query.get('status') ?? 'active';
      const search = (query.get('q') ?? '').trim().toLocaleLowerCase('pt-BR');
      if (!['active', 'inactive', 'all'].includes(status) || search.length > 100) {
        throw new HttpError(400, 'INVALID_QUERY', 'Filtros de serviço inválidos.');
      }
      const rows = db.prepare("SELECT * FROM services WHERE (? = 'all' OR active = ?) ORDER BY name COLLATE NOCASE, id")
        .all(status, status === 'inactive' ? 0 : 1);
      return { items: rows.filter(row => row.name.toLocaleLowerCase('pt-BR').includes(search)).map(toService) };
    },
    create(input) {
      const id = randomUUID();
      db.prepare('INSERT INTO services (id, name, price_cents, duration_minutes, description) VALUES (?, ?, ?, ?, ?)')
        .run(id, ...validate(input));
      return detail(id);
    },
    update(id, input) {
      const { changes } = db.prepare('UPDATE services SET name = ?, price_cents = ?, duration_minutes = ?, description = ? WHERE id = ? AND active = 1')
        .run(...validate(input), id);
      const service = detail(id);
      if (!changes) throw new HttpError(409, 'SERVICE_INACTIVE', 'O serviço está inativo e não pode ser editado.');
      return service;
    },
    deactivate(id) {
      db.prepare('UPDATE services SET active = 0 WHERE id = ? AND active = 1').run(id);
      return detail(id);
    },
  };
}
