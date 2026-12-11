const http = require('http');

// ========== База данных ==========
const db = {
  users: [
    { id: 1, email: 'ivan@test.ru',   name: 'Иван',   balance: 1000, referral_code: 'IVAN2026',   referred_by: null, bonus_balance: 0 },
    { id: 2, email: 'anna@test.ru',   name: 'Анна',   balance: 500,  referral_code: 'ANNA2026',   referred_by: null, bonus_balance: 0 },
    { id: 3, email: 'petr@test.ru',   name: 'Пётр',   balance: 4000, referral_code: 'PETR2026',   referred_by: null, bonus_balance: 0 },
    { id: 4, email: 'maria@test.ru',  name: 'Мария',  balance: 0,    referral_code: 'MARIA2026',  referred_by: null, bonus_balance: 0 },
    { id: 5, email: 'sergey@test.ru', name: 'Сергей', balance: 3000, referral_code: 'SERGEY2026', referred_by: null, bonus_balance: 0 },
  ],
  referrals: [],   // { id, referrerId, referredId, status, createdAt, completedAt }
  orders: [],      // { id, userId, amount, status, createdAt }
  bonuses: [],     // { id, userId, amount, reason, createdAt }
  settings: {
    referrer_bonus:  500,   // бонус тому кто пригласил
    referred_bonus:  200,   // бонус тому кого пригласили
    min_order:       1000,  // минимальная сумма первого заказа для начисления бонуса
    max_referrals:   10,    // максимум приглашений на одного пользователя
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

// ========== Сервер ==========
const server = http.createServer(async (req, res) => {
  const url    = new URL(req.url, 'http://localhost:3002');
  const path   = url.pathname;
  const method = req.method;

  console.log(`\n[${new Date().toLocaleTimeString()}] ${method} ${path}`);

  try {

    // GET /users/:id — данные пользователя с реферальной статистикой
    if (method === 'GET' && path.startsWith('/users/')) {
      const id   = parseInt(path.split('/')[2]);
      const user = db.users.find(u => u.id === id);
      if (!user) return sendJSON(res, 404, { error: `Пользователь с id=${id} не найден` });

      const referrals_sent = db.referrals.filter(r => r.referrerId === id);
      const completed      = referrals_sent.filter(r => r.status === 'completed');

      return sendJSON(res, 200, {
        ...user,
        stats: {
          referrals_sent:      referrals_sent.length,
          referrals_completed: completed.length,
          total_earned:        db.bonuses.filter(b => b.userId === id).reduce((s, b) => s + b.amount, 0),
        }
      });
    }

    // GET /referral/:code — проверить реферальный код
    if (method === 'GET' && path.startsWith('/referral/')) {
      const code = path.split('/')[2];
      const user = db.users.find(u => u.referral_code === code);
      if (!user) return sendJSON(res, 404, { error: `Реферальный код "${code}" не найден` });

      const referrals_count = db.referrals.filter(r => r.referrerId === user.id).length;
      const slots_left      = db.settings.max_referrals - referrals_count;

      return sendJSON(res, 200, {
        valid:        true,
        referrer:     { id: user.id, name: user.name },
        bonus:        db.settings.referred_bonus,
        slots_left,
      });
    }

    // POST /referral/apply — применить реферальный код при регистрации
    if (method === 'POST' && path === '/referral/apply') {
      const body = await parseBody(req);

      if (!body.user_id) return sendJSON(res, 400, { error: 'Поле user_id обязательно' });
      if (!body.code)    return sendJSON(res, 400, { error: 'Поле code обязательно' });

      const user     = db.users.find(u => u.id === body.user_id);
      if (!user) return sendJSON(res, 404, { error: `Пользователь с id=${body.user_id} не найден` });

      // Нельзя использовать свой код
      if (user.referral_code === body.code) {
        return sendJSON(res, 400, { error: 'Нельзя использовать собственный реферальный код' });
      }

      // Уже использовал чей-то код
      if (user.referred_by) {
        return sendJSON(res, 409, { error: 'Реферальный код уже был применён ранее' });
      }

      const referrer = db.users.find(u => u.referral_code === body.code);
      if (!referrer) return sendJSON(res, 404, { error: `Реферальный код "${body.code}" не найден` });

      // Проверяем цепочку — нельзя приглашать того кто тебя пригласил
      if (referrer.referred_by === user.id) {
        return sendJSON(res, 400, { error: 'Нельзя создать взаимную реферальную цепочку' });
      }

      // Проверяем лимит приглашений
      const referrals_count = db.referrals.filter(r => r.referrerId === referrer.id).length;
      if (referrals_count >= db.settings.max_referrals) {
        return sendJSON(res, 400, {
          error: `Пользователь достиг лимита приглашений (${db.settings.max_referrals})`,
        });
      }

      // Применяем код
      user.referred_by = referrer.id;

      // Начисляем приветственный бонус тому кого пригласили
      user.bonus_balance += db.settings.referred_bonus;
      const welcomeBonus = {
        id:        generateId(),
        userId:    user.id,
        amount:    db.settings.referred_bonus,
        reason:    `Приветственный бонус за регистрацию по коду ${body.code}`,
        createdAt: new Date().toISOString(),
      };
      db.bonuses.push(welcomeBonus);

      // Создаём запись реферала
      const referral = {
        id:          generateId(),
        referrerId:  referrer.id,
        referredId:  user.id,
        status:      'pending',  // ждём первый заказ
        createdAt:   new Date().toISOString(),
        completedAt: null,
      };
      db.referrals.push(referral);

      return sendJSON(res, 201, {
        message:       'Реферальный код применён успешно',
        welcome_bonus: db.settings.referred_bonus,
        referral:      { id: referral.id, status: 'pending' },
        hint:          `Сделайте первый заказ на сумму от ${db.settings.min_order} руб. чтобы активировать бонус для пригласившего`,
      });
    }

    // POST /orders — создать заказ
    if (method === 'POST' && path === '/orders') {
      const body = await parseBody(req);

      if (!body.user_id) return sendJSON(res, 400, { error: 'Поле user_id обязательно' });
      if (!body.amount)  return sendJSON(res, 400, { error: 'Поле amount обязательно' });
      if (body.amount <= 0) return sendJSON(res, 400, { error: 'amount должен быть больше нуля' });

      const user = db.users.find(u => u.id === body.user_id);
      if (!user) return sendJSON(res, 404, { error: `Пользователь с id=${body.user_id} не найден` });

      if (user.balance < body.amount) {
        return sendJSON(res, 402, {
          error:    'Недостаточно средств',
          balance:  user.balance,
          required: body.amount,
        });
      }

      // Создаём заказ
      user.balance -= body.amount;
      const order = {
        id:        generateId(),
        userId:    body.user_id,
        amount:    body.amount,
        status:    'completed',
        createdAt: new Date().toISOString(),
      };
      db.orders.push(order);

      // Проверяем реферальную программу
      const existingOrders = db.orders.filter(o => o.userId === body.user_id && o.id !== order.id);
      const isFirstOrder   = existingOrders.length === 0;
      let referralBonus    = null;

      if (isFirstOrder && user.referred_by) {
        const referral = db.referrals.find(r => r.referredId === body.user_id && r.status === 'pending');

        if (referral && body.amount >= db.settings.min_order) {
          // Начисляем бонус пригласившему
          const referrer = db.users.find(u => u.id === user.referred_by);
          referrer.bonus_balance += db.settings.referrer_bonus;

          const bonus = {
            id:        generateId(),
            userId:    referrer.id,
            amount:    db.settings.referrer_bonus,
            reason:    `Бонус за приглашение пользователя ${user.name}`,
            createdAt: new Date().toISOString(),
          };
          db.bonuses.push(bonus);

          // Обновляем статус реферала
          referral.status      = 'completed';
          referral.completedAt = new Date().toISOString();

          referralBonus = {
            referrer_rewarded: referrer.name,
            referrer_bonus:    db.settings.referrer_bonus,
            message:           `Пользователь ${referrer.name} получил бонус ${db.settings.referrer_bonus} руб.`,
          };
        } else if (referral && body.amount < db.settings.min_order) {
          referralBonus = {
            message: `Бонус не начислен: сумма заказа ${body.amount} руб. меньше минимальной ${db.settings.min_order} руб.`,
          };
        }
      }

      return sendJSON(res, 201, {
        message:       'Заказ создан успешно',
        order,
        new_balance:   user.balance,
        referral_bonus: referralBonus,
      });
    }

    // GET /referrals?user_id=X — список рефералов пользователя
    if (method === 'GET' && path === '/referrals') {
      const userId   = url.searchParams.get('user_id');
      const referrals = userId
        ? db.referrals.filter(r => r.referrerId === parseInt(userId))
        : db.referrals;

      const enriched = referrals.map(r => ({
        ...r,
        referred_user: db.users.find(u => u.id === r.referredId)?.name,
      }));

      return sendJSON(res, 200, { referrals: enriched, total: enriched.length });
    }

    // GET /bonuses?user_id=X — история бонусов
    if (method === 'GET' && path === '/bonuses') {
      const userId  = url.searchParams.get('user_id');
      const bonuses = userId
        ? db.bonuses.filter(b => b.userId === parseInt(userId))
        : db.bonuses;
      return sendJSON(res, 200, { bonuses, total: bonuses.length });
    }

    // GET /settings — настройки реферальной программы
    if (method === 'GET' && path === '/settings') {
      return sendJSON(res, 200, db.settings);
    }

    sendJSON(res, 404, { error: `Маршрут ${method} ${path} не найден` });

  } catch (err) {
    if (err.status) return sendJSON(res, err.status, { error: err.error });
    console.error(err);
    sendJSON(res, 500, { error: 'Внутренняя ошибка сервера' });
  }
});

server.listen(3002, () => {
  console.log('Referral сервер запущен: http://localhost:3002\n');
  console.log('Пользователи:');
  console.log('  1. ivan@test.ru    — код IVAN2026,   баланс 1000 руб');
  console.log('  2. anna@test.ru    — код ANNA2026,   баланс 500 руб');
  console.log('  3. petr@test.ru    — код PETR2026,   баланс 4000 руб');
  console.log('  4. maria@test.ru   — код MARIA2026,  баланс 0 руб');
  console.log('  5. sergey@test.ru  — код SERGEY2026, баланс 3000 руб');
  console.log('\nНастройки программы:');
  console.log('  Бонус пригласившему: 500 руб');
  console.log('  Бонус приглашённому: 200 руб');
  console.log('  Мин. сумма заказа:   1000 руб');
  console.log('  Макс. приглашений:   10');
  console.log('\nМаршруты:');
  console.log('  GET  /settings              — настройки программы');
  console.log('  GET  /users/:id             — данные пользователя');
  console.log('  GET  /referral/:code        — проверить код');
  console.log('  POST /referral/apply        — применить код');
  console.log('  POST /orders                — создать заказ');
  console.log('  GET  /referrals?user_id=X   — список рефералов');
  console.log('  GET  /bonuses?user_id=X     — история бонусов');
});
