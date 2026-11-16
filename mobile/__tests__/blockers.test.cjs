const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require(path.join(__dirname, 'node_modules/typescript'));

const session = {
  token: 'session-token', usuario: { id: 'user-1', nombre: 'Prueba', email: 'test@example.test' },
  empresa_id: 'company-1', roles: [], permisos: [],
};
const owner = 'user-1:company-1';
const occurred = '2028-02-29T12:34:56.000Z';
const outcomes = {
  confirmada: /validación confirmada/i,
  qr_invalido: /QR inválido/i,
  qr_revocado: /QR revocado/i,
  no_autorizado: /no autorizado/i,
  secuencia_invalida: /secuencia.*inválida/i,
};
const validacion = (resultado, tipo = 'abordaje', servicio_id = 'service-1') => ({
  validacion_id: `validation-${resultado}-${tipo}`, servicio_id, resultado, tipo,
  ocurrido_en: occurred, recibido_en: '2028-02-29T12:35:00.000Z',
});
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const scripts = new Map();

function runtime(overrides = {}, globals = {}) {
  const modules = new Map();
  function load(file) {
    const filename = path.resolve(__dirname, 'src', file);
    if (modules.has(filename)) return modules.get(filename).exports;
    if (!scripts.has(filename)) {
      const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
          jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
        },
      }).outputText;
      scripts.set(filename, new vm.Script(
        `(function(require,module,exports,__filename,__dirname,Date,fetch,setInterval,clearInterval){${source}\n})`,
        { filename },
      ));
    }
    const module = { exports: {} };
    modules.set(filename, module);
    const localRequire = (name) => {
      if (Object.hasOwn(overrides, name)) return overrides[name];
      if (!name.startsWith('.')) throw new Error(`Import sin mock: ${name}`);
      const base = path.resolve(path.dirname(filename), name);
      const resolved = ['.ts', '.tsx'].map((ext) => `${base}${ext}`).find(existsSync);
      assert.ok(resolved, `No se encontró ${name} desde ${filename}`);
      return load(resolved);
    };
    scripts.get(filename).runInThisContext()(
      localRequire, module, module.exports, filename, path.dirname(filename), globals.Date ?? Date,
      globals.fetch ?? (() => { throw new Error('HTTP no configurado'); }), () => 1, () => {},
    );
    return module.exports;
  }
  return { load };
}

function secureStore() {
  const values = new Map();
  const calls = [];
  const check = (action, key) => {
    calls.push({ action, key });
    if (!/^[\w.-]+$/.test(key)) throw new Error(`Clave SecureStore inválida: ${key}`);
  };
  return {
    values, calls,
    async getItemAsync(key) { check('get', key); return values.get(key) ?? null; },
    async setItemAsync(key, value) { check('set', key); values.set(key, value); },
    async deleteItemAsync(key) { check('delete', key); values.delete(key); },
  };
}

function hooks() {
  let current;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    useState(initial) {
      const view = current;
      const index = view.index++;
      if (!(index in view.slots)) view.slots[index] = typeof initial === 'function' ? initial() : initial;
      return [view.slots[index], (value) => {
        const next = typeof value === 'function' ? value(view.slots[index]) : value;
        if (!Object.is(next, view.slots[index])) { view.slots[index] = next; view.dirty = true; }
      }];
    },
    useRef(initial) {
      const index = current.index++;
      return current.slots[index] ??= { current: initial };
    },
    useCallback(callback, deps) {
      const index = current.index++;
      if (!same(current.slots[index]?.deps, deps)) current.slots[index] = { callback, deps };
      return current.slots[index].callback;
    },
    useEffect(effect, deps) {
      const view = current;
      const index = view.index++;
      const previous = view.slots[index];
      if (!same(previous?.deps, deps)) {
        view.slots[index] = { deps };
        view.effects.push(() => { previous?.cleanup?.(); view.slots[index].cleanup = effect(); });
      }
    },
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  function mount(Screen, props) {
    const view = { slots: [], index: 0, effects: [], dirty: true, tree: null };
    const render = () => {
      for (let i = 0; view.dirty; i++) {
        assert.ok(i < 20, 'El render no se estabilizó');
        view.dirty = false;
        view.index = 0;
        current = view;
        view.tree = Screen(props);
        for (const effect of view.effects.splice(0)) effect();
      }
    };
    const nodes = (type) => {
      const found = [];
      const visit = (node) => {
        if (Array.isArray(node)) return node.forEach(visit);
        if (!node || typeof node !== 'object') return;
        if (node.type === type) found.push(node);
        visit(node.props.children);
      };
      visit(view.tree);
      return found;
    };
    const find = (type, prop, value) => {
      const node = nodes(type).find((item) => item.props[prop] === value);
      assert.ok(node, `No se encontró ${type} con ${prop}=${value}`);
      return node;
    };
    const flush = async () => {
      for (let i = 0; i < 3; i++) { await new Promise(setImmediate); render(); }
    };
    render();
    return {
      nodes, find, render, flush,
      async click(title) {
        const button = find('Button', 'title', title);
        assert.ok(!button.props.disabled, `${title} está deshabilitado`);
        button.props.onPress();
        await flush();
      },
      change(label, value) { find('Field', 'label', label).props.onChangeText(value); render(); },
      dispose() { for (const slot of view.slots) slot?.cleanup?.(); },
    };
  }
  return { react, jsxRuntime: { jsx, jsxs: jsx, Fragment: 'Fragment' }, mount };
}

function environment(t, options = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const secure = secureStore();
  const rendering = hooks();
  const tasks = new Map();
  const gps = [];
  const sql = [];
  const requests = [];
  const env = { db, secure, tasks, gps, sql, requests, respond: () => response([]), beforeRun: null };
  const sqlite = {
    async execAsync(statement) { db.exec(statement); },
    async runAsync(statement, ...params) {
      sql.push({ statement, params });
      env.beforeRun?.(statement, params);
      return db.prepare(statement).run(...params);
    },
    async getAllAsync(statement, ...params) { return db.prepare(statement).all(...params).map((row) => ({ ...row })); },
    async getFirstAsync(statement, ...params) {
      const row = db.prepare(statement).get(...params);
      return row ? { ...row } : null;
    },
  };
  const modules = runtime({
    'expo-secure-store': secure,
    'expo-sqlite': { openDatabaseAsync: async () => sqlite },
    react: rendering.react,
    'react/jsx-runtime': rendering.jsxRuntime,
    '../ui': Object.fromEntries(['Body', 'Button', 'Feedback', 'Field', 'Loading', 'Page', 'Panel', 'Title'].map((name) => [name, name])),
    'react-native-qrcode-svg': { __esModule: true, default: 'QRCode' },
    'react-native': { Alert: { alert() {} }, AppState: { addEventListener: () => ({ remove() {} }) } },
    'expo-camera': { CameraView: 'CameraView', useCameraPermissions: () => [{ granted: true }, async () => ({ granted: true })] },
    'expo-task-manager': {
      defineTask: (name, callback) => tasks.set(name, callback), isTaskRegisteredAsync: async () => false,
    },
    'expo-location': {
      Accuracy: { Balanced: 3 }, requestForegroundPermissionsAsync: async () => ({ status: 'granted' }),
      requestBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
      hasStartedLocationUpdatesAsync: async () => gps.at(-1)?.action === 'start',
      startLocationUpdatesAsync: async (name, settings) => gps.push({ action: 'start', name, settings }),
      stopLocationUpdatesAsync: async (name) => gps.push({ action: 'stop', name }),
    },
  }, {
    Date: options.Date,
    fetch: async (url, init) => {
      const request = { path: new URL(url).pathname, method: init.method, headers: init.headers,
        body: init.body === undefined ? undefined : JSON.parse(init.body) };
      requests.push(request);
      return env.respond(request);
    },
  });
  env.load = modules.load;
  env.queue = modules.load('queue.ts');
  env.ErrorApi = modules.load('api.ts').ErrorApi;
  env.mount = async (name, selectedSession = session) => {
    const view = rendering.mount(modules.load(`screens/${name}.tsx`)[name], { session: selectedSession, onLogout() {} });
    t.after(() => view.dispose());
    await view.flush();
    return view;
  };
  return env;
}

const operation = (tipo, id = `${tipo}-id`) => ({
  idempotency_key: id, owner_id: owner, tipo, estado: 'pendiente_confirmacion', error: null,
  payload: { servicio_id: 'servicio / ñ', ocurrido_en: occurred, dispositivo_id: 'mobile',
    latitud: 19.4, longitud: -99.1, precision_metros: 4, descripcion: 'Observación', idempotency_key: 'no-usar' },
});

const service = {
  id: 'service-1', codigo: 'TR-1', asignacion_id: 'assignment-1', asignacion_estado: 'aceptada',
  estado_ejecucion: 'en_curso', fecha_servicio: '2028-02-29', hora_salida: '08:00',
  origen_nombre: 'Origen', destino_nombre: 'Destino', empresa_cliente_nombre: 'Cliente', vehiculo_placa: 'ABC-123', paradas: [],
};

function assertQr(view, resultado) {
  const matches = view.nodes('Feedback').filter((node) => outcomes[resultado].test(node.props.text));
  assert.ok(matches.length > 0, `No se muestra ${resultado}`);
  for (const node of matches) assert.equal(node.props.error, resultado !== 'confirmada');
  if (resultado !== 'confirmada') {
    assert.ok(!view.nodes('Feedback').some((node) => outcomes.confirmada.test(node.props.text)), 'Un QR rechazado no confirma ni autoriza');
  }
}

async function scan(view, token, tipo = 'abordaje') {
  await view.click('Abrir operación');
  await view.click('Escanear QR de abordaje/descenso');
  if (tipo === 'descenso') await view.click('Cambiar a descenso');
  const [camera] = view.nodes('CameraView');
  assert.ok(camera, 'La cámara debe estar disponible');
  camera.props.onBarcodeScanned({ data: token });
  await view.flush();
}

test('crearSolicitud conserva servicio, cuerpo e idempotencia sin mutar la operación', () => {
  const { crearSolicitud, ErrorApi } = (() => {
    const modules = runtime();
    return { ...modules.load('queueCore.ts'), ...modules.load('api.ts') };
  })();
  for (const tipo of ['ejecucion', 'qr', 'posicion', 'incidencia']) {
    const pending = operation(tipo);
    const before = structuredClone(pending);
    const request = crearSolicitud(pending, 'secure-token');
    const { servicio_id, ...body } = pending.payload;
    const rutas = {
      ejecucion: `/api/conductor/servicios/${encodeURIComponent(servicio_id)}/ejecucion`,
      qr: `/api/conductor/servicios/${encodeURIComponent(servicio_id)}/validaciones-qr`,
      posicion: '/api/conductor/posiciones', incidencia: '/api/conductor/incidencias',
    };
    assert.deepEqual(request, { ruta: rutas[tipo], metodo: 'POST', cuerpo: {
      ...body, ...(['posicion', 'incidencia'].includes(tipo) ? { servicio_id } : {}),
      ...(tipo === 'qr' ? { token: 'secure-token' } : {}), idempotency_key: pending.idempotency_key,
    } });
    assert.deepEqual(pending, before);
  }
  assert.throws(() => crearSolicitud(operation('qr')), (error) => error instanceof ErrorApi && error.status === 400);
});

test('sincronizarOperaciones entrega la respuesta exacta a confirmar y omite revisiones', async () => {
  const { sincronizarOperaciones } = runtime().load('queueCore.ts');
  const operations = ['ejecucion', 'qr', 'posicion', 'incidencia'].map((tipo) => operation(tipo));
  const replies = [undefined, validacion('qr_revocado'), { recibida: true }, null];
  const sent = [];
  const confirmed = [];
  const revision = { ...operation('qr', 'revision-id'), estado: 'requiere_revision' };
  await sincronizarOperaciones([revision, ...operations], {
    enviar: async (pending) => { sent.push(pending); return replies[operations.indexOf(pending)]; },
    confirmar: async (pending, reply) => { confirmed.push([pending, reply]); },
    marcarRevision: async () => assert.fail('No debe marcar revisión'),
    bloquearPosteriores: async () => assert.fail('No debe bloquear'),
  });
  assert.deepEqual(sent, operations);
  assert.equal(confirmed.length, operations.length);
  confirmed.forEach(([pending, reply], index) => {
    assert.equal(pending, operations[index]);
    assert.equal(reply, replies[index]);
  });
});

test('errores HTTP clasifican revisión o preservan la cola real y permiten reintento', async (t) => {
  for (const status of [0, 401, 403, 408, 429, 400, 409, 422, 500, 503]) {
    await t.test(`status ${status}`, async (t) => {
      const env = environment(t);
      const core = env.load('queueCore.ts');
      const failure = new env.ErrorApi(`fallo ${status}`, status);
      const calls = [];
      const first = operation('qr');
      const next = operation('posicion');
      const syncing = core.sincronizarOperaciones([first, next], {
        enviar: async (pending) => { calls.push(['enviar', pending]); throw failure; },
        confirmar: async () => calls.push(['confirmar']),
        marcarRevision: async (pending, message) => calls.push(['revisión', pending, message]),
        bloquearPosteriores: async (pending) => calls.push(['bloquear', pending]),
      });
      const review = [400, 409, 422].includes(status);
      if (status === 0 || review) await syncing;
      else await assert.rejects(syncing, (error) => error === failure);
      assert.deepEqual(calls, review
        ? [['enviar', first], ['revisión', first, failure.message], ['bloquear', first]]
        : [['enviar', first]]);

      const id = await env.queue.encolarQr(owner, service.id, 'secret-qr', 'abordaje', occurred);
      await env.queue.encolarPosicion(owner, service.id, 19.4, -99.1, 5, occurred);
      await env.queue.encolarIncidencia('other:company', 'other-service', 'observacion', 'media', 'Otra', occurred);
      const before = await env.queue.listarPendientes(owner);
      const foreign = await env.queue.listarPendientes('other:company');
      env.db.prepare('UPDATE operaciones_pendientes SET creada_en = ? WHERE idempotency_key = ?').run('2028-02-29T00:00:00.000Z', before[0].idempotency_key);
      env.db.prepare('UPDATE operaciones_pendientes SET creada_en = ? WHERE idempotency_key = ?').run('2028-02-29T00:00:01.000Z', before[1].idempotency_key);
      env.respond = () => {
        if (status === 0) throw new Error('Sin conexión');
        return response({ error: failure.message }, status);
      };
      const realSync = env.queue.sincronizarPendientes(session.token, owner);
      if (status === 0 || review) await realSync;
      else await assert.rejects(realSync, (error) => error instanceof env.ErrorApi && error.status === status);
      const after = await env.queue.listarPendientes(owner);
      if (review) {
        assert.deepEqual(after, before.map((pending, index) => ({ ...pending, estado: 'requiere_revision',
          error: index === 0 ? failure.message : 'bloqueada_por_operacion_anterior' })));
      } else assert.deepEqual(after, before);
      assert.deepEqual(await env.queue.listarPendientes('other:company'), foreign);
      assert.equal(env.requests.length, 1);
      assert.equal(env.requests[0].body.idempotency_key, id);
      assert.equal(env.secure.values.get(`transruta.pending-qr.${id}`), 'secret-qr');
      assert.equal(await env.queue.leerCache(env.queue.resultadoQrKey(owner)), null);
      env.respond = (request) => response(request.path.endsWith('validaciones-qr') ? validacion('confirmada') : {});
      await env.queue.sincronizarPendientes(session.token, owner);
      if (review) {
        assert.equal(env.requests.length, 1);
        assert.deepEqual(await env.queue.listarPendientes(owner), after);
      } else {
        assert.deepEqual(await env.queue.listarPendientes(owner), []);
        assert.deepEqual(env.requests[1], env.requests[0]);
        assert.equal(env.requests[2].body.servicio_id, service.id);
        assert.equal(env.requests[2].body.idempotency_key, before[1].idempotency_key);
      }
    });
  }
});

test('todos los resultados QR HTTP 200 se guardan antes de eliminar el pendiente', async (t) => {
  for (const resultado of Object.keys(outcomes)) {
    for (const tipo of ['abordaje', 'descenso']) {
      await t.test(`${resultado}/${tipo}`, async (t) => {
        const env = environment(t);
        const reply = validacion(resultado, tipo);
        env.respond = () => response(reply);
        const id = await env.queue.encolarQr(owner, service.id, 'qr-secret', tipo, occurred);
        assert.equal(typeof id, 'string');
        assert.ok(id.length > 0);
        const [pending] = await env.queue.listarPendientes(owner);
        assert.equal(pending.idempotency_key, id);
        assert.equal(pending.owner_id, owner);
        assert.deepEqual(pending.payload, { servicio_id: service.id, tipo, ocurrido_en: occurred, dispositivo_id: 'transruta-mobile' });
        assert.ok(!JSON.stringify(pending).includes('qr-secret'));
        const key = env.queue.resultadoQrKey(owner);
        assert.notEqual(key, env.queue.resultadoQrKey('other:company'));
        let savedBeforeDeletion = false;
        env.beforeRun = (statement, params) => {
          if (statement.startsWith('DELETE FROM operaciones_pendientes')) {
            const row = env.db.prepare('SELECT contenido FROM datos_cache WHERE clave = ?').get(key);
            assert.ok(row, 'El resultado debe persistir antes de borrar el pendiente');
            assert.deepEqual(JSON.parse(row.contenido), { idempotency_key: id, validacion: reply });
            assert.ok(env.db.prepare('SELECT 1 FROM operaciones_pendientes WHERE idempotency_key = ?').get(id));
            assert.equal(env.secure.values.get(`transruta.pending-qr.${id}`), 'qr-secret');
            assert.ok(params.includes(id));
            savedBeforeDeletion = true;
          }
        };
        await env.queue.sincronizarPendientes(session.token, owner);
        assert.ok(savedBeforeDeletion);
        assert.deepEqual(await env.queue.leerCache(key), { idempotency_key: id, validacion: reply });
        assert.deepEqual(await env.queue.listarPendientes(owner), []);
        assert.ok(!env.secure.values.has(`transruta.pending-qr.${id}`));
        assert.deepEqual(env.requests[0], { path: `/api/conductor/servicios/${service.id}/validaciones-qr`, method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${session.token}` },
          body: { tipo, ocurrido_en: occurred, dispositivo_id: 'transruta-mobile', token: 'qr-secret', idempotency_key: id } });
      });
    }
  }
});

test('si guardarCache falla, QR y token sobreviven y el reintento usa la misma idempotencia', async (t) => {
  const env = environment(t);
  const reply = validacion('qr_invalido');
  env.respond = () => response(reply);
  const id = await env.queue.encolarQr(owner, service.id, 'qr-secret', 'abordaje', occurred);
  const before = await env.queue.listarPendientes(owner);
  const failure = new Error('Cache no disponible');
  env.beforeRun = (statement) => { if (statement.includes('INSERT INTO datos_cache')) throw failure; };
  await assert.rejects(env.queue.sincronizarPendientes(session.token, owner), (error) => error === failure);
  assert.deepEqual(await env.queue.listarPendientes(owner), before);
  assert.equal(env.secure.values.get(`transruta.pending-qr.${id}`), 'qr-secret');
  assert.equal(await env.queue.leerCache(env.queue.resultadoQrKey(owner)), null);
  assert.ok(!env.sql.some(({ statement }) => statement.startsWith('DELETE FROM operaciones_pendientes')));
  env.beforeRun = null;
  await env.queue.sincronizarPendientes(session.token, owner);
  assert.deepEqual(env.requests[1], env.requests[0]);
  assert.deepEqual(await env.queue.leerCache(env.queue.resultadoQrKey(owner)), { idempotency_key: id, validacion: reply });
  assert.deepEqual(await env.queue.listarPendientes(owner), []);
});

test('cola real transmite posición e incidencia con servicio, campos e idempotencia intactos', async (t) => {
  const env = environment(t);
  env.respond = () => response({ recibida: true });
  await env.queue.encolarPosicion(owner, service.id, 19.4, -99.1, 5, occurred);
  await env.queue.encolarIncidencia(owner, service.id, 'retraso', 'media', 'Tráfico', occurred);
  const pending = await env.queue.listarPendientes(owner);
  await env.queue.sincronizarPendientes(session.token, owner);
  assert.equal(env.requests.length, 2);
  for (const operation of pending) {
    const request = env.requests.find((item) => item.body.idempotency_key === operation.idempotency_key);
    assert.ok(request);
    assert.equal(request.path, operation.tipo === 'posicion' ? '/api/conductor/posiciones' : '/api/conductor/incidencias');
    assert.equal(request.method, 'POST');
    assert.deepEqual(request.body, { ...operation.payload, idempotency_key: operation.idempotency_key });
    assert.equal(request.body.servicio_id, service.id);
    assert.equal(request.body.ocurrido_en, occurred);
  }
  assert.deepEqual(await env.queue.listarPendientes(owner), []);
});

test('claves seguras separan usuario/empresa sin cambiar el owner SQLite', async () => {
  const secure = secureStore();
  const { contextoKey, activeServiceKey, qrKey, guardarSesion, cargarSesion } = runtime({ 'expo-secure-store': secure }).load('session.ts');
  for (const selected of [session, { ...session, empresa_id: null }, { ...session, empresa_id: 'company-2' },
    { ...session, usuario: { ...session.usuario, id: 'user-2' } }]) {
    assert.equal(contextoKey(selected), `${selected.usuario.id}:${selected.empresa_id ?? 'plataforma'}`);
    assert.equal(activeServiceKey(selected), `transruta.active-service.${selected.usuario.id}.${selected.empresa_id ?? 'plataforma'}`);
    await secure.setItemAsync(activeServiceKey(selected), `${selected.usuario.id}-${selected.empresa_id}`);
    await secure.setItemAsync(qrKey(selected.usuario.id, selected.empresa_id), 'qr');
    await guardarSesion(selected);
    assert.deepEqual(await cargarSesion(), selected);
  }
  assert.equal(new Set([...secure.values.keys()].filter((key) => key.startsWith('transruta.active-service.'))).size, 4);
  await assert.rejects(secure.getItemAsync(`transruta.active-service.${owner}`), /Clave SecureStore inválida/);
});

test('Driver y locationTask comparten la clave segura, pero encolan con owner user:company', async (t) => {
  const env = environment(t);
  env.respond = (request) => response(request.path === '/api/conductor/servicios' ? [service] : {});
  const keys = env.load('session.ts');
  await keys.guardarSesion(session);
  const view = await env.mount('DriverScreen');
  await view.click('Abrir operación');
  await view.click('Compartir ubicación');
  const activeKey = keys.activeServiceKey(session);
  assert.equal(env.secure.values.get(activeKey), service.id);
  assert.equal(env.gps.at(-1).action, 'start');
  const taskName = env.load('locationTask.ts').LOCATION_TASK;
  env.respond = () => { throw new Error('Sin conexión'); };
  await env.tasks.get(taskName)({ data: { locations: [{ timestamp: Date.parse(occurred),
    coords: { latitude: 19.4, longitude: -99.1, accuracy: 5 } }] } });
  const [pending] = await env.queue.listarPendientes(owner);
  assert.equal(pending.owner_id, owner);
  assert.equal(pending.tipo, 'posicion');
  assert.equal(pending.payload.servicio_id, service.id);
  assert.equal(pending.payload.ocurrido_en, occurred);
  assert.equal(env.requests.at(-1).body.servicio_id, service.id);
  assert.equal(env.requests.at(-1).body.idempotency_key, pending.idempotency_key);
  await view.click('Detener seguimiento GPS');
  assert.ok(!env.secure.values.has(activeKey));
  assert.equal(env.gps.at(-1).action, 'stop');
  assert.ok(env.secure.calls.filter((call) => call.key === activeKey).some((call) => call.action === 'get'));
  assert.ok(env.secure.calls.every((call) => /^[\w.-]+$/.test(call.key)));
});

test('completar servicio elimina la misma clave segura de seguimiento', async (t) => {
  const env = environment(t);
  env.respond = (request) => response(request.path === '/api/conductor/servicios' ? [{ ...service, estado_ejecucion: 'llegada_registrada' }] : {});
  const key = env.load('session.ts').activeServiceKey(session);
  await env.secure.setItemAsync(key, service.id);
  const view = await env.mount('DriverScreen');
  await view.click('Abrir operación');
  await view.click('Completar servicio');
  assert.ok(!env.secure.values.has(key));
  assert.ok(env.secure.calls.some((call) => call.action === 'get' && call.key === key));
  assert.ok(env.secure.calls.some((call) => call.action === 'delete' && call.key === key));
});

test('Driver muestra cada resultado individual y el último persistido al reabrir offline', async (t) => {
  for (const resultado of Object.keys(outcomes)) {
    await t.test(resultado, async (t) => {
      const env = environment(t);
      await env.queue.encolarIncidencia(owner, 'other-service', 'observacion', 'media', 'Anterior', occurred);
      env.respond = () => response({ error: 'Revisar operación anterior' }, 422);
      await env.queue.sincronizarPendientes(session.token, owner);
      const reply = validacion(resultado);
      env.respond = (request) => response(request.path === '/api/conductor/servicios' ? [service] : reply);
      const view = await env.mount('DriverScreen');
      await scan(view, 'scanned-secret');
      assertQr(view, resultado);
      assert.match(view.nodes('Feedback')[0].props.text, outcomes[resultado]);
      assert.equal(view.nodes('Feedback')[0].props.error, resultado !== 'confirmada');
      const cached = await env.queue.leerCache(env.queue.resultadoQrKey(owner));
      assert.deepEqual(cached.validacion, reply);
      assert.equal((await env.queue.listarPendientes(owner)).length, 1);
      view.dispose();
      env.respond = () => { throw new Error('Sin conexión'); };
      const reopened = await env.mount('DriverScreen');
      assertQr(reopened, resultado);
      const children = reopened.nodes('Body').flatMap((node) => [node.props.children].flat()).join(' ');
      assert.ok(children.includes(reply.validacion_id));
      assert.ok(children.includes(reply.tipo));
      assert.ok(children.includes(reply.ocurrido_en));
    });
  }
});

test('un QR pendiente no hereda una confirmación anterior; sincronizar muestra su rechazo', async (t) => {
  const env = environment(t);
  await env.queue.guardarCache(env.queue.resultadoQrKey(owner), { idempotency_key: 'previous-id', validacion: validacion('confirmada') });
  env.respond = () => response([service]);
  const view = await env.mount('DriverScreen');
  env.respond = () => { throw new Error('Sin conexión'); };
  await scan(view, 'current-secret', 'descenso');
  const message = view.nodes('Feedback')[0].props.text;
  assert.match(message, /pendiente de confirmación/i);
  assert.doesNotMatch(message, outcomes.confirmada);
  const [pending] = await env.queue.listarPendientes(owner);
  assert.equal(pending.payload.tipo, 'descenso');
  const reply = validacion('qr_revocado', 'descenso');
  env.respond = (request) => response(request.path === '/api/conductor/servicios' ? [service] : reply);
  await view.click('Sincronizar (1 pendientes)');
  assertQr(view, 'qr_revocado');
  assert.deepEqual(await env.queue.leerCache(env.queue.resultadoQrKey(owner)), { idempotency_key: pending.idempotency_key, validacion: reply });
});

test('Employee muestra el QR seguro aunque HTTP falle o nunca termine', async (t) => {
  for (const mode of ['offline', '403', 'pendiente']) {
    await t.test(mode, async (t) => {
      const env = environment(t);
      const key = env.load('session.ts').qrKey(session.usuario.id, session.empresa_id);
      await env.secure.setItemAsync(key, 'stored-employee-qr');
      let resolveHttp;
      let loadedBeforeHttp = false;
      env.respond = () => {
        loadedBeforeHttp = env.secure.calls.some((call) => call.action === 'get' && call.key === key);
        if (mode === 'offline') throw new Error('Sin conexión');
        if (mode === '403') return response({ error: 'Sin permiso' }, 403);
        return new Promise((resolve) => { resolveHttp = resolve; });
      };
      const view = await env.mount('EmployeeScreen');
      assert.ok(loadedBeforeHttp);
      assert.equal(view.nodes('QRCode').length, 1);
      assert.equal(view.nodes('QRCode')[0].props.value, 'stored-employee-qr');
      assert.equal(env.requests.length, 1);
      assert.equal(env.requests[0].method, 'GET');
      assert.equal(env.secure.values.get(key), 'stored-employee-qr');
      if (mode === 'pendiente') {
        assert.equal(view.nodes('Loading').length, 1);
        resolveHttp(response([]));
        await view.flush();
        assert.equal(view.nodes('QRCode')[0].props.value, 'stored-employee-qr');
      } else assert.match(view.nodes('Feedback')[0].props.text, mode === 'offline' ? /Sin conexión/ : /Sin permiso/);
    });
  }
});

async function timezone(zone, callback) {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  try { await callback(); }
  finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
}

class LocalClock extends Date {
  constructor(...args) { super(...(args.length ? args : ['2028-03-01T02:30:00.000Z'])); }
  static now() { return Date.parse('2028-03-01T02:30:00.000Z'); }
}

const fields = { fecha: 'Fecha (AAAA-MM-DD)', hora: 'Hora de salida (HH:MM)', origen: 'Origen', destino: 'Destino', pasajeros: 'Cantidad de pasajeros' };
const agreements = [
  { acuerdo_id: 'agreement-1', empresa_transportista_nombre: 'Transportista Uno' },
  { acuerdo_id: 'agreement-2', empresa_transportista_nombre: 'Transportista Dos' },
];
async function client(t) {
  const env = environment(t, { Date: LocalClock });
  env.agreements = agreements;
  env.respond = (request) => response(request.path.endsWith('/acuerdos') ? env.agreements : []);
  const view = await env.mount('ClientScreen');
  const fill = (changes = {}) => {
    for (const [key, value] of Object.entries({ fecha: '2028-02-29', hora: '08:00', origen: ' Origen ', destino: ' Destino ', pasajeros: '2', ...changes })) {
      view.change(fields[key], value);
    }
  };
  return { env, view, fill, posts: () => env.requests.filter((request) => request.method === 'POST') };
}

test('Client usa fecha inicial y calendario de la zona local, con POST válido exacto', async (t) => {
  await timezone('America/New_York', async () => {
    const { view, fill, posts } = await client(t);
    assert.equal(new LocalClock().toISOString().slice(0, 10), '2028-03-01');
    assert.equal(view.find('Field', 'label', fields.fecha).props.value, '2028-02-29');
    await view.click('Transportista Dos');
    fill({ hora: '23:59', pasajeros: '0002' });
    await view.click('Enviar solicitud');
    assert.equal(posts().length, 1);
    assert.deepEqual(posts()[0].body, { acuerdo_id: 'agreement-2', tipo: 'no_planificado', fecha_servicio: '2028-02-29',
      hora_salida: '2028-03-01T04:59:00.000Z', origen_nombre: 'Origen', destino_nombre: 'Destino', pasajeros_cantidad: 2 });
  });
});

test('Client no hace POST con fechas, horas o cantidades inválidas', async (t) => {
  const cases = {
    fecha: ['2028-2-29', '2028-02-29x', '2028-02-29\n', '2027-02-29', '2100-02-29', '2028-04-31', '2028-00-10', '2028-13-01', '2028-01-00', '2028-01-32', ''],
    hora: ['8:00', '24:00', '23:60', '00:0', '12:30:00', '12:30\n', '-1:00', ''],
    pasajeros: ['', '0', '00', '-1', '+1', '1.0', '1.5', '1e2', '0x10', ' 2', '2 ', '2\n', 'NaN', 'Infinity', '9007199254740992', '２'],
    origen: ['   '], destino: ['\t'],
  };
  await timezone('America/New_York', async () => {
    for (const [field, values] of Object.entries(cases)) {
      for (const value of values) {
        await t.test(`${field}=${JSON.stringify(value)}`, async (t) => {
          const { view, fill, posts } = await client(t);
          fill({ [field]: value });
          await view.click('Enviar solicitud');
          assert.deepEqual(posts(), []);
          assert.equal(view.nodes('Feedback')[0].props.error, true);
          assert.ok(view.nodes('Feedback')[0].props.text.length > 0);
        });
      }
    }
  });
});

test('Client rechaza una hora inexistente por cambio local de horario', async (t) => {
  await timezone('America/New_York', async () => {
    const { view, fill, posts } = await client(t);
    fill({ fecha: '2028-03-12', hora: '02:30' });
    await view.click('Enviar solicitud');
    assert.deepEqual(posts(), []);
    assert.match(view.nodes('Feedback')[0].props.text, /no existe.*calendario local/i);
  });
});

test('Client acepta medianoche, año bisiesto de siglo y el máximo entero seguro', async (t) => {
  await timezone('UTC', async () => {
    const { view, fill, posts } = await client(t);
    fill({ fecha: '2000-02-29', hora: '00:00', pasajeros: String(Number.MAX_SAFE_INTEGER) });
    await view.click('Enviar solicitud');
    assert.equal(posts().length, 1);
    assert.equal(posts()[0].body.hora_salida, '2000-02-29T00:00:00.000Z');
    assert.equal(posts()[0].body.pasajeros_cantidad, Number.MAX_SAFE_INTEGER);
  });
});

test('Client sustituye un acuerdo retirado y rechaza selección inexistente o lista vacía', async (t) => {
  for (const mode of ['sustituir', 'callback-retirado', 'vacío']) {
    await t.test(mode, async (t) => {
      const { env, view, fill, posts } = await client(t);
      const removed = view.find('Button', 'title', 'Transportista Dos').props.onPress;
      await view.click('Transportista Dos');
      env.agreements = mode === 'vacío' ? [] : [{ acuerdo_id: 'agreement-3', empresa_transportista_nombre: 'Transportista Tres' }];
      await view.click('Actualizar');
      if (mode !== 'vacío') {
        const replacement = view.nodes('Button').find((node) => node.props.title.endsWith('Transportista Tres'));
        assert.ok(replacement);
        assert.equal(replacement.props.secondary, false);
      }
      if (mode === 'callback-retirado') { removed(); view.render(); }
      fill();
      await view.click('Enviar solicitud');
      if (mode === 'sustituir') {
        assert.equal(posts().length, 1);
        assert.equal(posts()[0].body.acuerdo_id, 'agreement-3');
      } else {
        assert.deepEqual(posts(), []);
        assert.match(view.nodes('Feedback')[0].props.text, /acuerdo vigente/i);
      }
    });
  }
});
