import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../src/app.mjs';
import { createPets } from '../src/pets.mjs';
import { openDatabase, migrate, migrationsDirectory } from '../src/database.mjs';

const input = { name: 'Rex', species: 'Cachorro', breed: 'Labrador', age: '3 anos', notes: 'Cuidados especiais', tutorId: 't1' };
function fixtures(db) {
  for (const role of ['gerente', 'atendente']) db.prepare('INSERT INTO employees (id,name,email,password_hash,role) VALUES (?,?,?,?,?)').run(role, role, role + '@example.test', 'fixture-only', role);
  db.exec("INSERT INTO tutors(id,name,phone,active) VALUES ('t1','Ana Souza','85999990000',1),('t2','Bruno Lima','85988880000',1),('t3','Tutor Inativo','85977770000',0)");
}
async function setup(t) {
  const db = openDatabase(':memory:'); migrate(db); fixtures(db);
  const cookies = {};
  for (const role of ['gerente', 'atendente']) {
    const token = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions(token_hash,employee_id,expires_at,created_at) VALUES (?,?,?,?)').run(createHash('sha256').update(token).digest('hex'), role, Date.now() + 100000, Date.now());
    cookies[role] = 'smartpet_session=' + token;
  }
  const errors = [];
  const server = createApp({ db, logger: { error: value => errors.push(value) } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  async function request(path, { method = 'GET', role = 'atendente', body, headers = {} } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api` + path, {
      method, headers: { Cookie: cookies[role] ?? '', 'X-SmartPet-Request': '1', 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: method === 'HEAD' ? null : await response.json() };
  }
  const create = async (body = input) => {
    const result = await request('/pets', { method: 'POST', body }); assert.equal(result.status, 201); return result.body.data;
  };
  return { db, request, create, errors };
}

test('pets: todas as rotas exigem sessão; DELETE não existe', async t => {
  const { request } = await setup(t);
  for (const [path, method] of [['/pets','GET'], ['/pets','POST'], ['/pets/id','GET'], ['/pets/id','PUT'], ['/pets/id/transfer','POST'], ['/pets/id/deactivate','POST']]) {
    assert.equal((await request(path, { method, role: '', body: method === 'GET' ? undefined : input })).status, 401);
  }
  assert.equal((await request('/pets/id', { method: 'DELETE', role: 'gerente' })).status, 405);
});

test('pets: atendente cadastra, consulta e edita sem criar transferência falsa', async t => {
  const { request, create } = await setup(t);
  const pet = await create();
  assert.equal(pet.tutorName, 'Ana Souza'); assert.equal(pet.active, true);
  const detail = (await request('/pets/' + pet.id)).body.data;
  assert.equal(detail.tutorHistory.length, 1);
  assert.equal(detail.tutorHistory[0].event, 'cadastro');
  assert.equal(detail.tutorHistory[0].employeeId, 'atendente');
  assert.equal(detail.tutorHistory[0].previousTutorId, null);
  assert.equal((await request('/pets/' + pet.id, { method: 'HEAD' })).status, 200);
  const updated = await request('/pets/' + pet.id, { method: 'PUT', body: { ...input, name: 'Rex Editado' } });
  assert.equal(updated.status, 200); assert.equal(updated.body.data.name, 'Rex Editado');
  assert.equal((await request('/pets/' + pet.id)).body.data.tutorHistory.length, 1);
  assert.equal((await request('/tutors/t1')).body.data.petCount, 1);
});

test('pets: cadastro exige tutor existente e ativo; valida campos e recusa campos administrativos', async t => {
  const { request, db } = await setup(t);
  for (const body of [{ ...input, tutorId: 'inexistente' }, { ...input, tutorId: '' }, { ...input, name: ' ' }, { ...input, species: 'Peixe' }, { ...input, age: 3 }, { ...input, breed: 'x'.repeat(101) }, { ...input, notes: 'x'.repeat(2001) }, { ...input, active: false }, { ...input, employeeId: 'gerente' }]) {
    assert.equal((await request('/pets', { method: 'POST', body })).status, 400);
  }
  assert.equal((await request('/pets', { method: 'POST', body: { ...input, tutorId: 't3' } })).status, 409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pets').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pet_tutor_history').get().n, 0);
});

test('pets: filtros combinados, busca literal e paginação determinística', async t => {
  const { request, create } = await setup(t);
  await create(); await create({ ...input, name: 'Mimi', species: 'Gato', breed: 'Siamês', tutorId: 't2' });
  for (const query of ['q=Rex', 'q=Labrador', 'q=Ana', 'species=Cachorro&tutorId=t1']) assert.equal((await request('/pets?' + query)).body.data.total, 1);
  assert.equal((await request('/pets?species=Gato&tutorId=t1')).body.data.total, 0);
  assert.equal((await request('/pets?tutorId=missing')).body.data.total, 0);
  const first = (await request('/pets?limit=1&page=1')).body.data, second = (await request('/pets?limit=1&page=2')).body.data;
  assert.equal(first.total, 2); assert.notEqual(first.items[0].id, second.items[0].id);
  for (const q of ['%', '_', "' OR 1=1 --"]) assert.equal((await request('/pets?q=' + encodeURIComponent(q))).body.data.total, 0);
  for (const query of ['species=Peixe', 'status=invalid', 'limit=101', 'limit=0', 'page=-1', 'page=abc']) assert.equal((await request('/pets?' + query)).status, 400);
});

test('pets: transferência preserva agendamentos, nomes históricos e atribui funcionário', async t => {
  const { create, request, db } = await setup(t); const pet = await create();
  db.exec("INSERT INTO services(id,name,price_cents,duration_minutes) VALUES ('s1','Banho',5000,60)");
  db.prepare("INSERT INTO appointments(id,pet_id,service_id,tutor_id,created_by_employee_id,date,time,price_cents,duration_minutes) VALUES ('a1',?,'s1','t1','gerente','2030-01-01','10:00',5000,60)").run(pet.id);
  const result = await request('/pets/' + pet.id + '/transfer', { method: 'POST', body: { tutorId: 't2', expectedTutorId: 't1' } });
  assert.equal(result.status, 200); assert.equal(result.body.data.tutorId, 't2');
  assert.equal(db.prepare("SELECT tutor_id FROM appointments WHERE id = 'a1'").get().tutor_id, 't1');
  assert.equal((await request('/tutors/t1')).body.data.petCount, 0);
  assert.equal((await request('/tutors/t2')).body.data.pets[0].id, pet.id);
  db.exec("UPDATE tutors SET name = 'Novo Nome' WHERE id = 't1'; UPDATE employees SET name = 'Outro Nome' WHERE id = 'atendente'");
  const detail = (await request('/pets/' + pet.id)).body.data;
  assert.equal(detail.activeAppointments, 1);
  assert.equal(detail.tutorHistory.length, 2);
  assert.equal(detail.tutorHistory[0].previousTutorName, 'Ana Souza');
  assert.equal(detail.tutorHistory[0].tutorName, 'Bruno Lima');
  assert.equal(detail.tutorHistory[0].employeeName, 'atendente');
  assert.ok(Date.parse(detail.tutorHistory[0].occurredAt));
});

test('pets: transferência concorrente e formulário antigo não sobrescrevem responsável', async t => {
  const { request, create } = await setup(t); const pet = await create();
  const transfer = { method: 'POST', body: { tutorId: 't2', expectedTutorId: 't1' } };
  const responses = await Promise.all([request('/pets/' + pet.id + '/transfer', transfer), request('/pets/' + pet.id + '/transfer', transfer)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  assert.equal((await request('/pets/' + pet.id, { method: 'PUT', body: input })).status, 409);
  const detail = (await request('/pets/' + pet.id)).body.data;
  assert.equal(detail.tutorId, 't2'); assert.equal(detail.tutorHistory.length, 2);
});

test('pets: recusa transferências inválidas; permite saída de tutor inativo', async t => {
  const { request, create, db } = await setup(t); const pet = await create();
  for (const [tutorId, status] of [['missing', 400], ['t1', 409], ['t3', 409]]) {
    assert.equal((await request('/pets/' + pet.id + '/transfer', { method: 'POST', body: { tutorId, expectedTutorId: 't1' } })).status, status);
  }
  assert.equal((await request('/pets/' + pet.id + '/transfer', { method: 'POST', body: { tutorId: 't2' } })).status, 400);
  assert.equal((await request('/pets/' + pet.id + '/transfer', { method: 'POST', body: { tutorId: 't2', expectedTutorId: 't1', employeeId: 'gerente' } })).status, 400);
  db.exec("UPDATE tutors SET active = 0 WHERE id = 't1'");
  assert.equal((await request('/pets/' + pet.id, { method: 'PUT', body: input })).status, 200);
  assert.equal((await request('/pets/' + pet.id + '/transfer', { method: 'POST', body: { tutorId: 't2', expectedTutorId: 't1' } })).status, 200);
});

test('pets: inativação somente gerente preserva vínculos e bloqueia novas alterações', async t => {
  const { request, create, db } = await setup(t); const pet = await create();
  db.exec("INSERT INTO services(id,name,price_cents,duration_minutes) VALUES ('s1','Banho',5000,60)");
  db.prepare("INSERT INTO appointments(id,pet_id,service_id,tutor_id,created_by_employee_id,date,time,price_cents,duration_minutes) VALUES ('a1',?,'s1','t1','gerente','2030-01-01','10:00',5000,60)").run(pet.id);
  const path = '/pets/' + pet.id + '/deactivate';
  assert.equal((await request(path, { method: 'POST' })).status, 403);
  assert.equal((await request(path, { method: 'POST', role: 'gerente' })).status, 200);
  assert.equal((await request(path, { method: 'POST', role: 'gerente' })).status, 200);
  assert.equal((await request('/pets')).body.data.total, 0);
  assert.equal((await request('/pets?status=inactive')).body.data.total, 1);
  assert.equal((await request('/pets?status=all')).body.data.total, 1);
  const detail = (await request('/pets/' + pet.id)).body.data;
  assert.equal(detail.active, false); assert.equal(detail.activeAppointments, 1); assert.equal(detail.tutorHistory.length, 1);
  assert.equal((await request('/tutors/t1')).body.data.pets[0].id, pet.id);
  assert.equal((await request('/pets/' + pet.id, { method: 'PUT', body: input })).status, 409);
  assert.equal((await request('/pets/' + pet.id + '/transfer', { method: 'POST', body: { tutorId: 't2', expectedTutorId: 't1' } })).status, 409);
});

test('pets: falha no histórico reverte tanto cadastro quanto troca de tutor', async t => {
  const { create, request, db } = await setup(t); const pet = await create();
  db.exec("CREATE TRIGGER fail_history BEFORE INSERT ON pet_tutor_history BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
  assert.equal((await request('/pets', { method: 'POST', body: input })).status, 500);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pets').get().n, 1);
  assert.equal((await request('/pets/' + pet.id + '/transfer', { method: 'POST', body: { tutorId: 't2', expectedTutorId: 't1' } })).status, 500);
  assert.equal(db.prepare('SELECT tutor_id FROM pets').get().tutor_id, 't1');
  assert.equal(db.prepare('SELECT count(*) AS n FROM pet_tutor_history').get().n, 1);
});

test('pets: autenticação expirada, origem externa e registros ausentes retornam erros padronizados', async t => {
  const { request, create, db } = await setup(t); const pet = await create();
  for (const headers of [{ Origin: 'https://external.example' }, { 'X-SmartPet-Request': '' }]) assert.equal((await request('/pets', { method: 'POST', body: input, headers })).status, 403);
  for (const [suffix, method, body] of [['', 'GET'], ['', 'PUT', input], ['/transfer', 'POST', { tutorId: 't2', expectedTutorId: 't1' }], ['/deactivate', 'POST']]) {
    const result = await request('/pets/missing' + suffix, { method, role: 'gerente', body });
    assert.equal(result.status, 404); assert.equal(result.body.error.code, 'PET_NOT_FOUND');
  }
  db.exec('UPDATE sessions SET expires_at = 0');
  assert.equal((await request('/pets/' + pet.id)).status, 401);
});

test('pets: migração registra vínculo legado sem inventar autoria; histórico persiste no arquivo', t => {
  const directory = mkdtempSync(join(tmpdir(), 'smartpet-pets-'));
  const filename = join(directory, 'pets.sqlite');
  let db = openDatabase(filename);
  t.after(() => { db?.close(); rmSync(directory, { recursive: true, force: true }); });
  for (const name of ['001_initial.sql', '002_sessions.sql']) copyFileSync(join(migrationsDirectory, name), join(directory, name));
  migrate(db, directory); fixtures(db);
  db.exec("INSERT INTO pets(id,name,species,tutor_id) VALUES ('legacy','Antigo','Gato','t1')");
  assert.deepEqual(migrate(db), ['003_pet_tutor_history.sql']);
  const pets = createPets(db);
  assert.equal(pets.detail('legacy').tutorHistory[0].event, 'migracao');
  assert.equal(pets.detail('legacy').tutorHistory[0].employeeId, null);
  pets.transfer('legacy', { tutorId: 't2', expectedTutorId: 't1' }, { id: 'gerente', name: 'Gerente' });
  assert.throws(() => db.exec("DELETE FROM tutors WHERE id = 't1'"), /FOREIGN KEY/);
  db.close(); db = null; db = openDatabase(filename);
  assert.deepEqual(migrate(db), []);
  assert.equal(createPets(db).detail('legacy').tutorHistory.length, 2);
  assert.equal(createPets(db).detail('legacy').tutorId, 't2');
});
