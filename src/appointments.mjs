import { randomUUID } from 'node:crypto';
import { HttpError } from './errors.mjs';

const transitions = {
  agendado: ['confirmado', 'cancelado'],
  confirmado: ['concluido', 'cancelado'],
  concluido: [],
  cancelado: [],
};
const appointmentView = 'SELECT a.*, p.name AS pet_name, s.name AS service_name, t.name AS tutor_name FROM appointments a JOIN pets p ON p.id = a.pet_id JOIN services s ON s.id = a.service_id JOIN tutors t ON t.id = a.tutor_id';
const clinicClock = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function view(row) {
  return {
    id: row.id, date: row.date, time: row.time, status: row.status, notes: row.notes,
    petId: row.pet_id, petName: row.pet_name, tutorId: row.tutor_id, tutorName: row.tutor_name,
    serviceId: row.service_id, serviceName: row.service_name,
    createdByEmployeeId: row.created_by_employee_id,
    priceCents: row.price_cents, durationMinutes: row.duration_minutes,
  };
}

function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function readSlot({ date, time }) {
  if (!validDate(date) || typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new HttpError(400, 'INVALID_SLOT', 'Informe uma data e um horário válidos.');
  }
  return { date, time, start: Date.parse(date + 'T' + time + ':00Z') / 1000 };
}

function requireFields(input, allowed) {
  if (Object.keys(input).some(key => !allowed.includes(key))) {
    throw new HttpError(400, 'INVALID_INPUT', 'Há um campo desconhecido no agendamento.');
  }
}

export function createAppointments(db, { now = Date.now } = {}) {
  function detail(id) {
    const row = db.prepare(appointmentView + ' WHERE a.id = ?').get(id);
    if (!row) throw new HttpError(404, 'APPOINTMENT_NOT_FOUND', 'Agendamento não encontrado.');
    return view(row);
  }

  function write(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function ensureFree(petId, start, duration, ignoredId = '') {
    const conflict = db.prepare(
      "SELECT 1 FROM appointments WHERE pet_id = ? AND id <> ? AND status IN ('agendado', 'confirmado') " +
      "AND unixepoch(date || 'T' || time || ':00Z') < ? " +
      "AND unixepoch(date || 'T' || time || ':00Z') + duration_minutes * 60 > ? LIMIT 1",
    ).get(petId, ignoredId, start + duration * 60, start);
    if (conflict) {
      throw new HttpError(409, 'APPOINTMENT_CONFLICT', 'Este pet já tem um atendimento que coincide com o horário escolhido.');
    }
  }

  function ensureFuture(slot) {
    const local = Object.fromEntries(clinicClock.formatToParts(now()).map(({ type, value }) => [type, value]));
    const currentSlot = local.year + '-' + local.month + '-' + local.day + 'T' + local.hour + ':' + local.minute;
    if (slot.date + 'T' + slot.time <= currentSlot) {
      throw new HttpError(400, 'PAST_APPOINTMENT', 'Escolha uma data e um horário futuros.');
    }
  }

  return {
    detail,
    list(query) {
      const date = query.get('date');
      const status = query.get('status') ?? 'all';
      if (!validDate(date) || (status !== 'all' && !Object.hasOwn(transitions, status))) {
        throw new HttpError(400, 'INVALID_QUERY', 'Informe uma data e uma situação válidas para a agenda.');
      }
      const rows = db.prepare(appointmentView + " WHERE a.date = ? AND (? = 'all' OR a.status = ?) ORDER BY a.time, a.id")
        .all(date, status, status);
      return { items: rows.map(view) };
    },
    create(input, employee) {
      requireFields(input, ['petId', 'serviceId', 'date', 'time', 'notes']);
      const { petId, serviceId, notes = '' } = input;
      const slot = readSlot(input);
      ensureFuture(slot);
      if (typeof petId !== 'string' || !petId || typeof serviceId !== 'string' || !serviceId ||
          typeof notes !== 'string' || notes.trim().length > 1000) {
        throw new HttpError(400, 'INVALID_INPUT', 'Escolha um pet e um serviço. As observações devem ter até 1.000 caracteres.');
      }
      return write(() => {
        const pet = db.prepare('SELECT p.tutor_id, p.active, t.active AS tutor_active FROM pets p JOIN tutors t ON t.id = p.tutor_id WHERE p.id = ?').get(petId);
        if (!pet?.active || !pet.tutor_active) {
          throw new HttpError(409, 'PET_UNAVAILABLE', 'O pet precisa estar ativo e vinculado a um tutor ativo.');
        }
        const service = db.prepare('SELECT price_cents, duration_minutes, active FROM services WHERE id = ?').get(serviceId);
        if (!service?.active) throw new HttpError(409, 'SERVICE_UNAVAILABLE', 'Escolha um serviço ativo.');
        ensureFree(petId, slot.start, service.duration_minutes);
        const id = randomUUID();
        db.prepare('INSERT INTO appointments (id, pet_id, service_id, tutor_id, created_by_employee_id, date, time, price_cents, duration_minutes, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, petId, serviceId, pet.tutor_id, employee.id, slot.date, slot.time, service.price_cents, service.duration_minutes, notes.trim());
        return detail(id);
      });
    },
    reschedule(id, input) {
      requireFields(input, ['date', 'time']);
      const slot = readSlot(input);
      ensureFuture(slot);
      return write(() => {
        const current = detail(id);
        if (!transitions[current.status].length) {
          throw new HttpError(409, 'APPOINTMENT_FINAL', 'Atendimentos concluídos ou cancelados não podem ser reagendados.');
        }
        ensureFree(current.petId, slot.start, current.durationMinutes, id);
        db.prepare('UPDATE appointments SET date = ?, time = ? WHERE id = ?').run(slot.date, slot.time, id);
        return detail(id);
      });
    },
    changeStatus(id, input) {
      requireFields(input, ['status']);
      if (typeof input.status !== 'string' || !Object.hasOwn(transitions, input.status)) {
        throw new HttpError(400, 'INVALID_STATUS', 'Informe uma situação válida.');
      }
      return write(() => {
        const current = detail(id);
        if (current.status === input.status) return current;
        if (!transitions[current.status].includes(input.status)) {
          throw new HttpError(409, 'INVALID_STATUS_TRANSITION', 'Esta mudança de situação não está disponível para o atendimento.');
        }
        db.prepare('UPDATE appointments SET status = ? WHERE id = ?').run(input.status, id);
        return detail(id);
      });
    },
  };
}
