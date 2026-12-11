const http = require('http');

// ========== База данных ==========
const db = {
  users: [
    { id: 1, email: 'ivan@test.ru',   name: 'Иван',   registered_at: '2026-01-15T10:00:00Z' },
    { id: 2, email: 'anna@test.ru',   name: 'Анна',   registered_at: '2026-02-20T14:00:00Z' },
    { id: 3, email: 'petr@test.ru',   name: 'Пётр',   registered_at: '2026-03-10T09:00:00Z' },
  ],
  events: [],       // все события
  sessions: [],     // сессии пользователей
  ab_tests: [
    {
      id: 1,
      name: 'button_color_test',
      description: 'Тест цвета кнопки оформления заказа',
      variants: ['red', 'green', 'blue'],
      active: true,
    },
    {
      id: 2,
      name: 'checkout_flow_test',
      description: 'Тест процесса оформления заказа',
      variants: ['one_page', 'multi_step'],
      active: false,
    },
  ],
  funnels: {
    purchase: ['page_viewed', 'product_clicked', 'add_to_cart', 'checkout_started', 'purchase_completed'],
    registration: ['landing_viewed', 'signup_clicked', 'form_filled', 'user_registered'],
  },
};

// ========== Вспомогательные функции ==========
function sendJSON(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data, null, 2));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      if (!body) return resolve({});
      const ct = req.headers['content-type'] || '';
      if (!ct.includes('application/json')) {
        return reject({ status: 400, error: `Неверный Content-Type: "${ct}"` });
      }
      try { resolve(JSON.parse(body)); }
      catch (e) { reject({ status: 400, error: 'Невалидный JSON' }); }
    });
  });
}

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

// Допустимые события
const VALID_EVENTS = [
  'page_viewed', 'button_clicked', 'product_clicked',
  'add_to_cart', 'checkout_started', 'purchase_completed',
  'user_registered', 'landing_viewed', 'signup_clicked',
  'form_filled', 'session_started', 'session_ended',
  'subscription_started', 'subscription_cancelled',
];

// ========== Сервер ==========
const server = http.createServer(async (req, res) => {
  const url    = new URL(req.url, 'http://localhost:3003');
  const path   = url.pathname;
  const method = req.method;

  console.log(`\n[${new Date().toLocaleTimeString()}] ${method} ${path}`);

  try {

    // POST /events — отправить событие
    if (method === 'POST' && path === '/events') {
      const body = await parseBody(req);

      // Валидация обязательных полей
      if (!body.event_type) return sendJSON(res, 400, { error: 'Поле event_type обязательно' });
      if (!body.user_id)    return sendJSON(res, 400, { error: 'Поле user_id обязательно' });
      if (!body.session_id) return sendJSON(res, 400, { error: 'Поле session_id обязательно' });

      // Проверяем тип события
      if (!VALID_EVENTS.includes(body.event_type)) {
        return sendJSON(res, 400, {
          error:        `Неизвестный тип события: "${body.event_type}"`,
          valid_events: VALID_EVENTS,
        });
      }

      // Проверяем пользователя
      const user = db.users.find(u => u.id === body.user_id);
      if (!user) return sendJSON(res, 404, { error: `Пользователь с id=${body.user_id} не найден` });

      // Проверяем дубли — одно событие не должно отправляться дважды подряд
      const lastEvent = db.events
        .filter(e => e.userId === body.user_id && e.sessionId === body.session_id)
        .slice(-1)[0];

      if (lastEvent && lastEvent.eventType === body.event_type) {
        return sendJSON(res, 409, {
          error:      'Дублирующееся событие — это же событие уже было отправлено',
          last_event: lastEvent,
        });
      }

      // Проверяем порядок воронки
      if (db.funnels.purchase.includes(body.event_type)) {
        const sessionEvents = db.events
          .filter(e => e.sessionId === body.session_id)
          .map(e => e.eventType);

        const expectedIndex = db.funnels.purchase.indexOf(body.event_type);
        if (expectedIndex > 0) {
          const prevStep = db.funnels.purchase[expectedIndex - 1];
          if (!sessionEvents.includes(prevStep)) {
            return sendJSON(res, 422, {
              error:         `Нарушен порядок воронки. Ожидается сначала событие "${prevStep}"`,
              current_event: body.event_type,
              funnel:        db.funnels.purchase,
            });
          }
        }
      }

      // Сохраняем событие
      const event = {
        id:         generateId(),
        eventType:  body.event_type,
        userId:     body.user_id,
        sessionId:  body.session_id,
        properties: body.properties || {},
        timestamp:  new Date().toISOString(),
      };
      db.events.push(event);

      return sendJSON(res, 201, {
        message:  'Событие записано',
        event_id: event.id,
        event,
      });
    }

    // POST /sessions — начать сессию
    if (method === 'POST' && path === '/sessions') {
      const body = await parseBody(req);

      if (!body.user_id) return sendJSON(res, 400, { error: 'Поле user_id обязательно' });

      const user = db.users.find(u => u.id === body.user_id);
      if (!user) return sendJSON(res, 404, { error: `Пользователь с id=${body.user_id} не найден` });

      // Проверяем нет ли активной сессии
      const activeSession = db.sessions.find(s => s.userId === body.user_id && s.status === 'active');
      if (activeSession) {
        return sendJSON(res, 409, {
          error:   'У пользователя уже есть активная сессия',
          session: activeSession,
        });
      }

      const session = {
        id:        generateId(),
        userId:    body.user_id,
        status:    'active',
        startedAt: new Date().toISOString(),
        endedAt:   null,
        platform:  body.platform || 'web',
        device:    body.device || 'unknown',
      };
      db.sessions.push(session);

      return sendJSON(res, 201, { message: 'Сессия начата', session });
    }

    // PATCH /sessions/:id/end — завершить сессию
    if (method === 'PATCH' && path.includes('/sessions/') && path.endsWith('/end')) {
      const id      = path.split('/')[2];
      const session = db.sessions.find(s => s.id === id);

      if (!session) return sendJSON(res, 404, { error: `Сессия ${id} не найдена` });
      if (session.status === 'ended') return sendJSON(res, 400, { error: 'Сессия уже завершена' });

      session.status  = 'ended';
      session.endedAt = new Date().toISOString();

      const duration = Math.round((new Date(session.endedAt) - new Date(session.startedAt)) / 1000);
      const events   = db.events.filter(e => e.sessionId === session.id);

      return sendJSON(res, 200, {
        message:  'Сессия завершена',
        session,
        duration_seconds: duration,
        events_count:     events.length,
      });
    }

    // GET /events?user_id=X&event_type=Y — получить события
    if (method === 'GET' && path === '/events') {
      const userId    = url.searchParams.get('user_id');
      const eventType = url.searchParams.get('event_type');
      const sessionId = url.searchParams.get('session_id');

      let events = [...db.events];
      if (userId)    events = events.filter(e => e.userId    === parseInt(userId));
      if (eventType) events = events.filter(e => e.eventType === eventType);
      if (sessionId) events = events.filter(e => e.sessionId === sessionId);

      return sendJSON(res, 200, { events, total: events.length });
    }

    // GET /analytics/funnel — анализ воронки
    if (method === 'GET' && path === '/analytics/funnel') {
      const funnelName = url.searchParams.get('name') || 'purchase';
      const funnel     = db.funnels[funnelName];

      if (!funnel) return sendJSON(res, 404, { error: `Воронка "${funnelName}" не найдена` });

      const uniqueSessions = [...new Set(db.events.map(e => e.sessionId))];
      const steps = funnel.map((step, index) => {
        const count = uniqueSessions.filter(sid =>
          db.events.some(e => e.sessionId === sid && e.eventType === step)
        ).length;

        const prevCount = index === 0 ? count :
          uniqueSessions.filter(sid =>
            db.events.some(e => e.sessionId === sid && e.eventType === funnel[index - 1])
          ).length;

        const conversion = prevCount > 0 ? Math.round((count / prevCount) * 100) : 0;

        return {
          step:       index + 1,
          event:      step,
          count,
          conversion: `${conversion}%`,
        };
      });

      return sendJSON(res, 200, { funnel: funnelName, steps });
    }

    // GET /analytics/retention — анализ возвращаемости
    if (method === 'GET' && path === '/analytics/retention') {
      const userStats = db.users.map(user => {
        const userSessions  = db.sessions.filter(s => s.userId === user.id);
        const userEvents    = db.events.filter(e => e.userId === user.id);
        const purchases     = userEvents.filter(e => e.eventType === 'purchase_completed');

        return {
          user_id:        user.id,
          name:           user.name,
          sessions_count: userSessions.length,
          events_count:   userEvents.length,
          purchases:      purchases.length,
          last_seen:      userEvents.length > 0
            ? userEvents.slice(-1)[0].timestamp
            : null,
        };
      });

      return sendJSON(res, 200, { retention: userStats });
    }

    // GET /analytics/ab-test/:id — результаты A/B теста
    if (method === 'GET' && path.startsWith('/analytics/ab-test/')) {
      const id   = parseInt(path.split('/')[3]);
      const test = db.ab_tests.find(t => t.id === id);

      if (!test) return sendJSON(res, 404, { error: `A/B тест с id=${id} не найден` });

      const results = test.variants.map(variant => {
        const variantEvents = db.events.filter(e =>
          e.properties && e.properties.ab_variant === variant
        );
        const conversions = variantEvents.filter(e => e.eventType === 'purchase_completed').length;

        return {
          variant,
          events:      variantEvents.length,
          conversions,
          conv_rate:   variantEvents.length > 0
            ? `${Math.round((conversions / variantEvents.length) * 100)}%`
            : '0%',
        };
      });

      return sendJSON(res, 200, { test: test.name, active: test.active, results });
    }

    // GET /analytics/events-stats — статистика по типам событий
    if (method === 'GET' && path === '/analytics/events-stats') {
      const stats = VALID_EVENTS.map(type => ({
        event_type: type,
        count:      db.events.filter(e => e.eventType === type).length,
      })).filter(s => s.count > 0);

      return sendJSON(res, 200, { stats, total_events: db.events.length });
    }

    sendJSON(res, 404, { error: `Маршрут ${method} ${path} не найден` });

  } catch (err) {
    if (err.status) return sendJSON(res, err.status, { error: err.error });
    console.error(err);
    sendJSON(res, 500, { error: 'Внутренняя ошибка сервера' });
  }
});

server.listen(3003, () => {
  console.log('Analytics сервер запущен: http://localhost:3003\n');
  console.log('Пользователи:');
  console.log('  1. ivan@test.ru  — зарегистрирован 15.01.2026');
  console.log('  2. anna@test.ru  — зарегистрирована 20.02.2026');
  console.log('  3. petr@test.ru  — зарегистрирован 10.03.2026');
  console.log('\nДопустимые события:');
  console.log('  page_viewed, button_clicked, product_clicked');
  console.log('  add_to_cart, checkout_started, purchase_completed');
  console.log('  user_registered, landing_viewed, signup_clicked');
  console.log('  form_filled, session_started, session_ended');
  console.log('  subscription_started, subscription_cancelled');
  console.log('\nВоронки:');
  console.log('  purchase:     page_viewed → product_clicked → add_to_cart → checkout_started → purchase_completed');
  console.log('  registration: landing_viewed → signup_clicked → form_filled → user_registered');
  console.log('\nМаршруты:');
  console.log('  POST  /events                    — отправить событие');
  console.log('  GET   /events                    — получить события (фильтры: user_id, event_type, session_id)');
  console.log('  POST  /sessions                  — начать сессию');
  console.log('  PATCH /sessions/:id/end          — завершить сессию');
  console.log('  GET   /analytics/funnel?name=X   — анализ воронки');
  console.log('  GET   /analytics/retention       — анализ возвращаемости');
  console.log('  GET   /analytics/ab-test/:id     — результаты A/B теста');
  console.log('  GET   /analytics/events-stats    — статистика событий');
});
