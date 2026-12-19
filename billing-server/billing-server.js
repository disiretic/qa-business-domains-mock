const http = require('http');

// ========== База данных ==========
const nextYearDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

const db = {
  plans: [
    { id: 1, name: 'Free',       price: 0,     period: 'month', features: { api_calls: 100,  storage_gb: 1,  users: 1,  support: 'none'     }},
    { id: 2, name: 'Starter',    price: 299,   period: 'month', features: { api_calls: 1000, storage_gb: 10, users: 5,  support: 'email'    }},
    { id: 3, name: 'Pro',        price: 999,   period: 'month', features: { api_calls: 10000,storage_gb: 50, users: 20, support: 'priority' }},
    { id: 4, name: 'Enterprise', price: 4999,  period: 'month', features: { api_calls: -1,   storage_gb: 500,users: -1, support: '24/7'     }},
  ],
  users: [
    { id: 1, email: 'free@test.ru',       name: 'Иван',    balance: 5000,  subscription: null },
    { id: 2, email: 'starter@test.ru',    name: 'Анна',    balance: 10000, subscription: null },
    { id: 3, email: 'pro@test.ru',        name: 'Пётр',    balance: 50000, subscription: null },
    { id: 4, email: 'nofunds@test.ru',    name: 'Мария',   balance: 100,   subscription: null },
    { id: 5, email: 'enterprise@test.ru', name: 'Сергей',  balance: 999999,subscription: null },
  ],
  subscriptions: [],
  payments: [],
  invoices: [],
  promocodes: [
    { code: 'WELCOME20', discount_percent: 20, valid_until: 'nextYearDate', max_uses: 100, used: 0, active: true },
    { code: 'HALF50',    discount_percent: 50, valid_until: '2026-01-01', max_uses: 10,  used: 0, active: true },
    { code: 'EXPIRED',   discount_percent: 10, valid_until: '2025-01-01', max_uses: 100, used: 0, active: true },
    { code: 'USED100',   discount_percent: 15, valid_until: 'nextYearDate', max_uses: 1,   used: 1, active: true },
  ],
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

function addMonths(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d.toISOString();
}

function round2(num) {
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

// ========== Сервер ==========
const server = http.createServer(async (req, res) => {
  const url    = new URL(req.url, 'http://localhost:3001');
  const path   = url.pathname;
  const method = req.method;

  console.log(`\n[${new Date().toLocaleTimeString()}] ${method} ${path}`);

  try {

    // GET /plans — список тарифных планов
    if (method === 'GET' && path === '/plans') {
      return sendJSON(res, 200, { plans: db.plans });
    }

    // GET /plans/:id — один план
    if (method === 'GET' && path.startsWith('/plans/')) {
      const id   = parseInt(path.split('/')[2]);
      const plan = db.plans.find(p => p.id === id);
      if (!plan) return sendJSON(res, 404, { error: `План с id=${id} не найден` });
      return sendJSON(res, 200, plan);
    }

    // GET /users/:id — данные пользователя
    if (method === 'GET' && path.startsWith('/users/')) {
      const id   = parseInt(path.split('/')[2]);
      const user = db.users.find(u => u.id === id);
      if (!user) return sendJSON(res, 404, { error: `Пользователь с id=${id} не найден` });
      const sub  = db.subscriptions.find(s => s.userId === id && s.status === 'active');
      return sendJSON(res, 200, { ...user, active_subscription: sub || null });
    }

    // POST /subscriptions — оформить подписку
    if (method === 'POST' && path === '/subscriptions') {
      const body = await parseBody(req);

      if (!body.user_id)  return sendJSON(res, 400, { error: 'Поле user_id обязательно' });
      if (!body.plan_id)  return sendJSON(res, 400, { error: 'Поле plan_id обязательно' });

      const user = db.users.find(u => u.id === body.user_id);
      if (!user) return sendJSON(res, 404, { error: `Пользователь с id=${body.user_id} не найден` });

      const plan = db.plans.find(p => p.id === body.plan_id);
      if (!plan) return sendJSON(res, 404, { error: `План с id=${body.plan_id} не найден` });

      // Проверяем нет ли уже активной подписки
      const existingSub = db.subscriptions.find(s => s.userId === body.user_id && s.status === 'active');
      if (existingSub) {
        return sendJSON(res, 409, {
          error:    'У пользователя уже есть активная подписка',
          current:  existingSub,
          hint:     'Используйте PUT /subscriptions/:id для смены тарифа'
        });
      }

      // Применяем промокод если есть
      let finalPrice  = plan.price;
      let discount    = 0;
      let promoApplied = null;

      if (body.promo_code) {
        const promo = db.promocodes.find(p => p.code === body.promo_code);

        if (!promo)        return sendJSON(res, 404, { error: `Промокод "${body.promo_code}" не найден` });
        if (!promo.active) return sendJSON(res, 400, { error: `Промокод "${body.promo_code}" неактивен` });
        if (new Date(promo.valid_until) < new Date()) {
          return sendJSON(res, 400, { error: `Промокод "${body.promo_code}" истёк` });
        }
        if (promo.used >= promo.max_uses) {
          return sendJSON(res, 400, { error: `Промокод "${body.promo_code}" исчерпан` });
        }

        discount    = round2(plan.price * promo.discount_percent / 100);
        finalPrice  = round2(plan.price - discount);
        promoApplied = { code: promo.code, discount_percent: promo.discount_percent, discount_amount: discount };
        promo.used++;
      }

      // Бесплатный план — не списываем деньги
      if (plan.price === 0) {
        const sub = {
          id:         generateId(),
          userId:     body.user_id,
          planId:     body.plan_id,
          planName:   plan.name,
          status:     'active',
          price:      0,
          trial:      false,
          startedAt:  new Date().toISOString(),
          expiresAt:  addMonths(new Date(), 1),
        };
        db.subscriptions.push(sub);
        return sendJSON(res, 201, { message: 'Бесплатная подписка оформлена', subscription: sub });
      }

      // Триал период — 14 дней бесплатно
      if (body.trial) {
        const alreadyUsedTrial = db.subscriptions.find(s => s.userId === body.user_id && s.trial);
        if (alreadyUsedTrial) {
          return sendJSON(res, 400, { error: 'Триал период уже был использован' });
        }

        const trialEnd = new Date();
        trialEnd.setDate(trialEnd.getDate() + 14);

        const sub = {
          id:         generateId(),
          userId:     body.user_id,
          planId:     body.plan_id,
          planName:   plan.name,
          status:     'trial',
          price:      finalPrice,
          trial:      true,
          startedAt:  new Date().toISOString(),
          expiresAt:  trialEnd.toISOString(),
          next_payment: trialEnd.toISOString(),
        };
        db.subscriptions.push(sub);
        return sendJSON(res, 201, {
          message:      'Триал период активирован на 14 дней',
          subscription: sub,
          warning:      `После окончания триала будет списано ${finalPrice} руб.`
        });
      }

      // Проверяем баланс
      if (user.balance < finalPrice) {
        return sendJSON(res, 402, {
          error:    'Недостаточно средств',
          balance:  user.balance,
          required: finalPrice,
          shortage: round2(finalPrice - user.balance),
        });
      }

      // Списываем деньги
      user.balance = round2(user.balance - finalPrice);

      // Создаём подписку
      const sub = {
        id:           generateId(),
        userId:       body.user_id,
        planId:       body.plan_id,
        planName:     plan.name,
        status:       'active',
        price:        finalPrice,
        trial:        false,
        promo:        promoApplied,
        startedAt:    new Date().toISOString(),
        expiresAt:    addMonths(new Date(), 1),
      };
      db.subscriptions.push(sub);

      // Создаём платёж
      const payment = {
        id:          generateId(),
        userId:      body.user_id,
        subId:       sub.id,
        amount:      finalPrice,
        original:    plan.price,
        discount,
        status:      'success',
        createdAt:   new Date().toISOString(),
      };
      db.payments.push(payment);

      // Создаём инвойс
      const invoice = {
        id:          generateId(),
        number:      `INV-${db.invoices.length + 1001}`,
        userId:      body.user_id,
        paymentId:   payment.id,
        plan:        plan.name,
        amount:      finalPrice,
        original:    plan.price,
        discount,
        promo:       promoApplied,
        period:      `${sub.startedAt.slice(0,10)} — ${sub.expiresAt.slice(0,10)}`,
        createdAt:   new Date().toISOString(),
      };
      db.invoices.push(invoice);

      return sendJSON(res, 201, {
        message:      'Подписка оформлена успешно',
        subscription: sub,
        payment,
        invoice:      { id: invoice.id, number: invoice.number },
        new_balance:  user.balance,
      });
    }

    // PUT /subscriptions/:id — сменить тариф
    if (method === 'PUT' && path.startsWith('/subscriptions/')) {
      const id  = path.split('/')[2];
      const sub = db.subscriptions.find(s => s.id === id);
      if (!sub) return sendJSON(res, 404, { error: `Подписка ${id} не найдена` });
      if (sub.status === 'cancelled') return sendJSON(res, 400, { error: 'Нельзя изменить отменённую подписку' });

      const body = await parseBody(req);
      if (!body.plan_id) return sendJSON(res, 400, { error: 'Поле plan_id обязательно' });

      const newPlan = db.plans.find(p => p.id === body.plan_id);
      if (!newPlan) return sendJSON(res, 404, { error: `План с id=${body.plan_id} не найден` });
      if (newPlan.id === sub.planId) return sendJSON(res, 400, { error: 'Вы уже на этом тарифе' });

      const user = db.users.find(u => u.id === sub.userId);
      const oldPlan = db.plans.find(p => p.id === sub.planId);

      // Апгрейд — доплата за остаток периода
      if (newPlan.price > oldPlan.price) {
        const diff = round2(newPlan.price - oldPlan.price);
        if (user.balance < diff) {
          return sendJSON(res, 402, {
            error:    'Недостаточно средств для апгрейда',
            required: diff,
            balance:  user.balance,
          });
        }
        user.balance = round2(user.balance - diff);
        sub.planId   = newPlan.id;
        sub.planName = newPlan.name;
        sub.price    = newPlan.price;
        return sendJSON(res, 200, {
          message:     `Тариф повышен до ${newPlan.name}`,
          subscription: sub,
          charged:     diff,
          new_balance: user.balance,
        });
      }

      // Даунгрейд — применяется со следующего периода
      sub.pending_plan = newPlan.id;
      return sendJSON(res, 200, {
        message:     `Тариф будет понижен до ${newPlan.name} со следующего периода`,
        subscription: sub,
        effective:   sub.expiresAt,
      });
    }

    // DELETE /subscriptions/:id — отменить подписку
    if (method === 'DELETE' && path.startsWith('/subscriptions/')) {
      const id  = path.split('/')[2];
      const sub = db.subscriptions.find(s => s.id === id);
      if (!sub) return sendJSON(res, 404, { error: `Подписка ${id} не найдена` });
      if (sub.status === 'cancelled') return sendJSON(res, 400, { error: 'Подписка уже отменена' });

      sub.status      = 'cancelled';
      sub.cancelledAt = new Date().toISOString();

      return sendJSON(res, 200, {
        message:      'Подписка отменена. Доступ сохраняется до конца оплаченного периода.',
        subscription: sub,
        access_until: sub.expiresAt,
      });
    }

    // GET /subscriptions/:id — детали подписки
    if (method === 'GET' && path.startsWith('/subscriptions/')) {
      const id  = path.split('/')[2];
      const sub = db.subscriptions.find(s => s.id === id);
      if (!sub) return sendJSON(res, 404, { error: `Подписка ${id} не найдена` });
      return sendJSON(res, 200, sub);
    }

    // GET /payments?user_id=X — история платежей
    if (method === 'GET' && path === '/payments') {
      const userId   = url.searchParams.get('user_id');
      const payments = userId
        ? db.payments.filter(p => p.userId === parseInt(userId))
        : db.payments;
      return sendJSON(res, 200, { payments, total: payments.length });
    }

    // GET /invoices?user_id=X — инвойсы
    if (method === 'GET' && path === '/invoices') {
      const userId   = url.searchParams.get('user_id');
      const invoices = userId
        ? db.invoices.filter(i => i.userId === parseInt(userId))
        : db.invoices;
      return sendJSON(res, 200, { invoices, total: invoices.length });
    }

    // GET /promocodes/:code — проверить промокод
    if (method === 'GET' && path.startsWith('/promocodes/')) {
      const code  = path.split('/')[2];
      const promo = db.promocodes.find(p => p.code === code);
      if (!promo) return sendJSON(res, 404, { error: `Промокод "${code}" не найден` });

      const expired  = new Date(promo.valid_until) < new Date();
      const exhausted = promo.used >= promo.max_uses;

      return sendJSON(res, 200, {
        code:             promo.code,
        discount_percent: promo.discount_percent,
        valid_until:      promo.valid_until,
        expired,
        exhausted,
        available:        !expired && !exhausted && promo.active,
      });
    }

    sendJSON(res, 404, { error: `Маршрут ${method} ${path} не найден` });

  } catch (err) {
    if (err.status) return sendJSON(res, err.status, { error: err.error });
    console.error(err);
    sendJSON(res, 500, { error: 'Внутренняя ошибка сервера' });
  }
});

server.listen(3001, () => {
  console.log('Billing сервер запущен: http://localhost:3001\n');
  console.log('Тарифные планы:');
  console.log('  1. Free       — 0 руб/мес');
  console.log('  2. Starter    — 299 руб/мес');
  console.log('  3. Pro        — 999 руб/мес');
  console.log('  4. Enterprise — 4999 руб/мес');
  console.log('\nПользователи:');
  console.log('  1. free@test.ru       — баланс 5 000 руб');
  console.log('  2. starter@test.ru    — баланс 10 000 руб');
  console.log('  3. pro@test.ru        — баланс 50 000 руб');
  console.log('  4. nofunds@test.ru    — баланс 100 руб');
  console.log('  5. enterprise@test.ru — баланс 999 999 руб');
  console.log('\nПромокоды:');
  console.log('  WELCOME20 — скидка 20%, активен');
  console.log('  HALF50    — скидка 50%, истёк');
  console.log('  EXPIRED   — скидка 10%, истёк');
  console.log('  USED100   — скидка 15%, исчерпан');
  console.log('\nМаршруты:');
  console.log('  GET    /plans                    — список тарифов');
  console.log('  GET    /plans/:id                — один тариф');
  console.log('  GET    /users/:id                — данные пользователя');
  console.log('  POST   /subscriptions            — оформить подписку');
  console.log('  GET    /subscriptions/:id        — детали подписки');
  console.log('  PUT    /subscriptions/:id        — сменить тариф');
  console.log('  DELETE /subscriptions/:id        — отменить подписку');
  console.log('  GET    /payments?user_id=X       — история платежей');
  console.log('  GET    /invoices?user_id=X       — инвойсы');
  console.log('  GET    /promocodes/:code         — проверить промокод');
});
