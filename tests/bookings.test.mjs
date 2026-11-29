import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/app.mjs';
import { openDatabase, migrate } from '../src/database.mjs';

async function setup(t) {
  const db = openDatabase(':memory:');
  migrate(db);
  const now = () => Date.parse('2026-11-25T12:00:00Z');
  const tokens = { gerente: 'a'.repeat(64), atendente: 'b'.repeat(64) };
  for (const role of ['gerente', 'atendente']) {
    db.prepare('INSERT INTO employees (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)')
      .run(role, role, role + '@example.test', 'fixture', role);
    db.prepare('INSERT INTO sessions (token_hash, employee_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(createHash('sha256').update(tokens[role]).digest('hex'), role, now() + 60000, now());
  }
  db.exec("INSERT INTO tutors (id, name, phone) VALUES ('t1', 'Ana Teste', '85999990000'), ('t2', 'Bia Teste', '85999990001')");
  db.exec("INSERT INTO pets (id, tutor_id, name, species) VALUES ('p1', 't1', 'Luna', 'Cachorro'), ('p2', 't2', 'Pipoca', 'Gato')");
  const server = createApp({ db, now });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  async function request(path, method = 'GET', role = 'atendente', body) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api' + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-SmartPet-Request': '1',
        ...(role ? { Cookie: 'smartpet_session=' + tokens[role] } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, ...await response.json() };
  }
  return { db, request };
}

const serviceInput = { name: 'Banho e Hidratação', priceCents: 4590, durationMinutes: 60 };

test('catálogo é protegido por sessão e só o gerente pode cadastrar, editar e inativar', async t => {
  const { request } = await setup(t);
  assert.equal((await request('/services', 'GET', null)).status, 401);
  assert.equal((await request('/services', 'POST', 'atendente', serviceInput)).status, 403);
  assert.equal((await request('/services', 'POST', 'gerente', { ...serviceInput, priceCents: 45.5 })).status, 400);
  const created = await request('/services', 'POST', 'gerente', serviceInput);
  assert.equal(created.status, 201);
  const path = '/services/' + created.data.id;
  assert.equal((await request('/services?q=' + encodeURIComponent('HIDRATAÇÃO'))).data.items[0].id, created.data.id);
  assert.equal((await request(path)).data.priceCents, 4590);
  assert.equal((await request(path, 'PUT', 'atendente', serviceInput)).status, 403);
  assert.equal((await request(path, 'PUT', 'gerente', { ...serviceInput, priceCents: 5000 })).data.priceCents, 5000);
  assert.equal((await request(path + '/deactivate', 'POST', 'atendente')).status, 403);
  assert.equal((await request(path + '/deactivate', 'POST', 'gerente')).data.active, false);
  assert.deepEqual((await request('/services')).data.items, []);
  assert.equal((await request('/services?status=inactive')).data.items[0].id, created.data.id);
});

test('conflitos cobrem a duração inteira, inclusive à meia-noite, e aceitam limites adjacentes', async t => {
  const { request } = await setup(t);
  const service = (await request('/services', 'POST', 'gerente', serviceInput)).data;
  const reserve = (time, date = '2026-11-30', petId = 'p1') => request('/appointments', 'POST', 'atendente', {
    petId, serviceId: service.id, date, time,
  });
  assert.equal((await reserve('09:00')).status, 201);
  assert.equal((await reserve('09:30')).error.code, 'APPOINTMENT_CONFLICT');
  assert.equal((await reserve('09:30', '2026-11-30', 'p2')).status, 201);
  assert.equal((await reserve('10:00')).status, 201);
  assert.equal((await reserve('23:30')).status, 201);
  assert.equal((await reserve('00:00', '2026-12-01')).error.code, 'APPOINTMENT_CONFLICT');
  assert.equal((await reserve('00:30', '2026-12-01')).status, 201);
  assert.equal((await reserve('10:00', '2026-11-31')).status, 400);
  assert.equal((await reserve('08:59', '2026-11-25')).error.code, 'PAST_APPOINTMENT');
  assert.deepEqual((await request('/appointments?date=2026-11-30')).data.items.map(item => item.time), ['09:00', '09:30', '10:00', '23:30']);
});

test('reagendamento preserva a reserva em caso de conflito e o histórico mantém os valores contratados', async t => {
  const { db, request } = await setup(t);
  const service = (await request('/services', 'POST', 'gerente', serviceInput)).data;
  const reserve = time => request('/appointments', 'POST', 'atendente', {
    petId: 'p1', serviceId: service.id, date: '2026-11-30', time,
  });
  const first = (await reserve('09:00')).data;
  const second = (await reserve('11:00')).data;
  const path = '/appointments/' + first.id;
  assert.equal((await request(path + '/reschedule', 'POST', 'atendente', { date: first.date, time: '11:30' })).status, 409);
  assert.equal((await request(path)).data.time, '09:00');
  assert.equal((await request(path + '/reschedule', 'POST', 'atendente', { date: first.date, time: '09:30' })).data.time, '09:30');
  assert.equal((await request(path + '/status', 'POST', 'atendente', { status: 'concluido' })).status, 409);
  assert.equal((await request(path + '/status', 'POST', 'atendente', { status: 'confirmado' })).data.status, 'confirmado');
  assert.equal((await request(path + '/status', 'POST', 'atendente', { status: 'concluido' })).data.status, 'concluido');
  assert.equal((await request('/appointments/' + second.id + '/status', 'POST', 'atendente', { status: 'cancelado' })).data.status, 'cancelado');
  assert.equal((await reserve('11:00')).status, 201);
  assert.equal((await request('/appointments?date=2026-11-30&status=cancelado')).data.items[0].id, second.id);
  await request('/services/' + service.id, 'PUT', 'gerente', { ...serviceInput, priceCents: 6000, durationMinutes: 30 });
  db.exec("UPDATE pets SET tutor_id = 't2' WHERE id = 'p1'");
  await request('/services/' + service.id + '/deactivate', 'POST', 'gerente');
  assert.equal((await reserve('14:00')).error.code, 'SERVICE_UNAVAILABLE');
  const old = (await request(path)).data;
  assert.equal(old.priceCents, 4590);
  assert.equal(old.durationMinutes, 60);
  assert.equal(old.tutorId, 't1');
  assert.equal(old.createdByEmployeeId, 'atendente');
  assert.equal((await request(path + '/reschedule', 'POST', 'atendente', { date: first.date, time: '14:00' })).status, 409);
});
