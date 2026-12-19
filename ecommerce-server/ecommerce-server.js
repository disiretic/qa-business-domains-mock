const http = require('http');

// ========== База данных в памяти ==========
const db = {
  users: [
    { id: 1, email: 'admin@shop.ru',  password: 'admin123',  role: 'admin' },
    { id: 2, email: 'user@shop.ru',   password: 'user123',   role: 'user'  },
    { id: 3, email: 'banned@shop.ru', password: 'banned123', role: 'banned'},
  ],
  products: [
    { id: 1, name: 'Ноутбук',    price: 75000, stock: 5  },
    { id: 2, name: 'Мышь',       price: 1500,  stock: 20 },
    { id: 3, name: 'Клавиатура', price: 3000,  stock: 0  },
    { id: 4, name: 'Монитор',    price: 25000, stock: 3  },
  ],
  carts: {},    // { userId: [...items] }
  orders: [],
  tokens: {},   // { token: { userId, expiresAt } }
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
        return reject({ status: 400, error: `Неверный Content-Type: "${ct}". Ожидается application/json` });
      }
      try { resolve(JSON.parse(body)); }
      catch (e) { reject({ status: 400, error: 'Невалидный JSON в теле запроса' }); }
    });
  });
}

function generateToken() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// Проверяет токен из заголовка Authorization: Bearer <token>
// Возвращает объект пользователя или null
function authenticate(req) {
  const authHeader = req.headers['authorization'] || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7);
  const session = db.tokens[token];
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    delete db.tokens[token];
    return null;
  }
  return db.users.find(u => u.id === session.userId) || null;
}

// ========== Сервер ==========
const server = http.createServer(async (req, res) => {
  const url    = new URL(req.url, 'http://localhost:3004');
  const path   = url.pathname;
  const method = req.method;

  console.log(`\n[${new Date().toLocaleTimeString()}] ${method} ${path}`);

  try {

    // --------------------------------------------------
    // POST /auth/login — вход, получение токена
    // --------------------------------------------------
    if (method === 'POST' && path === '/auth/login') {
      const body = await parseBody(req);

      if (!body.email)    return sendJSON(res, 400, { error: 'Поле email обязательно' });
      if (!body.password) return sendJSON(res, 400, { error: 'Поле password обязательно' });

      const user = db.users.find(u => u.email === body.email);

      // Намеренно одинаковая ошибка — не даём угадать что именно неверно
      if (!user || user.password !== body.password) {
        return sendJSON(res, 401, { error: 'Неверный email или пароль' });
      }

      if (user.role === 'banned') {
        return sendJSON(res, 403, { error: 'Аккаунт заблокирован' });
      }

      const token     = generateToken();
      const expiresAt = Date.now() + 30 * 60 * 1000; // 30 минут
      db.tokens[token] = { userId: user.id, expiresAt };

      return sendJSON(res, 200, {
        token,
        expires_in: '30 минут',
        user: { id: user.id, email: user.email, role: user.role },
      });
    }

    // --------------------------------------------------
    // POST /auth/logout — выход, инвалидация токена
    // --------------------------------------------------
    if (method === 'POST' && path === '/auth/logout') {
      const authHeader = req.headers['authorization'] || '';
      if (authHeader.startsWith('Bearer ')) {
        delete db.tokens[authHeader.slice(7)];
      }
      return sendJSON(res, 200, { message: 'Вы вышли из системы' });
    }

    // --------------------------------------------------
    // GET /products — список товаров (публичный)
    // --------------------------------------------------
    if (method === 'GET' && path === '/products') {
      return sendJSON(res, 200, { products: db.products });
    }

    // --------------------------------------------------
    // GET /products/:id — один товар (публичный)
    // --------------------------------------------------
    if (method === 'GET' && path.startsWith('/products/')) {
      const id      = parseInt(path.split('/')[2]);
      const product = db.products.find(p => p.id === id);
      if (!product) return sendJSON(res, 404, { error: `Товар с id=${id} не найден` });
      return sendJSON(res, 200, product);
    }

    // --------------------------------------------------
    // Всё ниже — только для авторизованных
    // --------------------------------------------------
    const user = authenticate(req);

    if (!user) {
      return sendJSON(res, 401, {
        error:  'Требуется авторизация',
        hint:   'Передайте заголовок Authorization: Bearer <token>',
      });
    }

    // Корзина — отдельная для каждого пользователя
    if (!db.carts[user.id]) db.carts[user.id] = [];
    const cart = db.carts[user.id];

    // --------------------------------------------------
    // GET /cart
    // --------------------------------------------------
    if (method === 'GET' && path === '/cart') {
      const total = cart.reduce((s, i) => s + i.price * i.quantity, 0);
      return sendJSON(res, 200, { items: cart, total, user: user.email });
    }

    // --------------------------------------------------
    // POST /cart
    // --------------------------------------------------
    if (method === 'POST' && path === '/cart') {
      const body = await parseBody(req);

      if (!body.product_id) return sendJSON(res, 400, { error: 'Поле product_id обязательно' });
      if (!body.quantity)   return sendJSON(res, 400, { error: 'Поле quantity обязательно' });
      if (body.quantity < 1) return sendJSON(res, 400, { error: 'quantity должен быть >= 1' });

      const product = db.products.find(p => p.id === body.product_id);
      if (!product) return sendJSON(res, 404, { error: `Товар с id=${body.product_id} не найден` });
      if (product.stock === 0) return sendJSON(res, 409, { error: `Товар "${product.name}" закончился на складе` });
      if (body.quantity > product.stock) {
        return sendJSON(res, 409, { error: `Недостаточно товара. На складе: ${product.stock} шт.` });
      }

      const existing = cart.find(i => i.product_id === body.product_id);
      if (existing) { existing.quantity += body.quantity; }
      else { cart.push({ product_id: body.product_id, name: product.name, price: product.price, quantity: body.quantity }); }

      return sendJSON(res, 200, { message: `"${product.name}" добавлен в корзину`, cart });
    }

    // --------------------------------------------------
    // DELETE /cart
    // --------------------------------------------------
    if (method === 'DELETE' && path === '/cart') {
      db.carts[user.id] = [];
      return sendJSON(res, 200, { message: 'Корзина очищена' });
    }

    // --------------------------------------------------
    // POST /orders — оформить заказ
    // --------------------------------------------------
    if (method === 'POST' && path === '/orders') {
      const body = await parseBody(req);

      if (cart.length === 0) return sendJSON(res, 400, { error: 'Корзина пуста' });
      if (!body.card_number) return sendJSON(res, 400, { error: 'Поле card_number обязательно' });
      if (!body.card_expiry) return sendJSON(res, 400, { error: 'Поле card_expiry обязательно' });
      if (!body.card_cvv)    return sendJSON(res, 400, { error: 'Поле card_cvv обязательно' });

      const cardNum = body.card_number.replace(/\s/g, '');
      if (!/^\d{16}$/.test(cardNum))        return sendJSON(res, 400, { error: 'card_number — ровно 16 цифр' });
      if (!/^\d{3,4}$/.test(body.card_cvv)) return sendJSON(res, 400, { error: 'card_cvv — 3 или 4 цифры' });

      if (cardNum === '0000000000000000') {
        return sendJSON(res, 402, { error: 'Банк отклонил платёж', code: 'PAYMENT_DECLINED' });
      }

      const total = cart.reduce((s, i) => s + i.price * i.quantity, 0);
      const order = {
        id: db.orders.length + 1,
        user_id: user.id,
        user_email: user.email,
        items: [...cart],
        total,
        status: 'paid',
        created_at: new Date().toISOString(),
      };

      cart.forEach(item => {
        const p = db.products.find(p => p.id === item.product_id);
        if (p) p.stock -= item.quantity;
      });

      db.orders.push(order);
      db.carts[user.id] = [];

      return sendJSON(res, 201, { message: 'Заказ оформлен!', order });
    }

    // --------------------------------------------------
    // GET /orders — история заказов
    // Обычный пользователь видит только свои,
    // админ видит все
    // --------------------------------------------------
    if (method === 'GET' && path === '/orders') {
      const orders = user.role === 'admin'
        ? db.orders
        : db.orders.filter(o => o.user_id === user.id);
      return sendJSON(res, 200, { orders, role: user.role });
    }

    // --------------------------------------------------
    // DELETE /orders/:id — отменить заказ (только admin)
    // --------------------------------------------------
    if (method === 'DELETE' && path.startsWith('/orders/')) {
      if (user.role !== 'admin') {
        return sendJSON(res, 403, { error: 'Недостаточно прав. Требуется роль admin' });
      }
      const id  = parseInt(path.split('/')[2]);
      const idx = db.orders.findIndex(o => o.id === id);
      if (idx === -1) return sendJSON(res, 404, { error: `Заказ с id=${id} не найден` });
      const [removed] = db.orders.splice(idx, 1);
      return sendJSON(res, 200, { message: `Заказ #${id} отменён`, order: removed });
    }

    // --------------------------------------------------
    // GET /admin/users — список пользователей (только admin)
    // --------------------------------------------------
    if (method === 'GET' && path === '/admin/users') {
      if (user.role !== 'admin') {
        return sendJSON(res, 403, { error: 'Недостаточно прав. Требуется роль admin' });
      }
      const safeUsers = db.users.map(({ password, ...u }) => u);
      return sendJSON(res, 200, { users: safeUsers });
    }

    sendJSON(res, 404, { error: `Маршрут ${method} ${path} не найден` });

  } catch (err) {
    if (err.status) return sendJSON(res, err.status, { error: err.error });
    console.error(err);
    sendJSON(res, 500, { error: 'Внутренняя ошибка сервера' });
  }
});

server.listen(3004, () => {
  console.log('Магазин v2 запущен: http://localhost:3000\n');
  console.log('Пользователи:');
  console.log('  admin@shop.ru  / admin123  (роль: admin)');
  console.log('  user@shop.ru   / user123   (роль: user)');
  console.log('  banned@shop.ru / banned123 (роль: banned)');
  console.log('\nМаршруты:');
  console.log('  POST   /auth/login      — вход');
  console.log('  POST   /auth/logout     — выход');
  console.log('  GET    /products        — каталог (публичный)');
  console.log('  GET    /products/:id    — товар (публичный)');
  console.log('  GET    /cart            — корзина (auth)');
  console.log('  POST   /cart            — добавить в корзину (auth)');
  console.log('  DELETE /cart            — очистить корзину (auth)');
  console.log('  POST   /orders          — оформить заказ (auth)');
  console.log('  GET    /orders          — история заказов (auth)');
  console.log('  DELETE /orders/:id      — отменить заказ (admin)');
  console.log('  GET    /admin/users     — список юзеров (admin)');
});
