=====================================================================
 README - SETUP GUIDE
 Ragner Gift Card API  +  TH Gamers Bot API  +  GORIB Shop API
=====================================================================
 Goal: connect all three reseller APIs to your own website/backend, test
 them, place orders, and receive results safely.
 Companion file: API_DOCUMENTATION.txt (all endpoints in detail)

 Two setups are included:
   SETUP A - Laravel (PHP)    <- your main stack
   SETUP B - Node.js / Express (for MERN)


---------------------------------------------------------------------
 STEP 0 - GET YOUR CREDENTIALS
---------------------------------------------------------------------
 Ragner Gift Card
   1. Get an API key (and webhook secret) from Telegram @ragner82
      (Public API menu) or your administrator.
   2. Fund your wallet (all orders are paid from wallet balance).

 TH Gamers Bot
   1. Open Telegram @thgamesbot, enable API access, get your API key.
   2. Add your SERVER's public IPv4 to the allowlist
      (Profile -> API access -> IP address config) if required.
      Find your IP seen by the API with:  GET /my-ip
   3. Top up balance in Telegram (no add-balance API exists).

 GORIB Shop
   1. Log in at goribucshop.com -> My account -> copy your API key
      (48 alphanumeric characters).
   2. Fund your account balance (orders are paid from it; failed items
      are refunded automatically).
   3. Docs: https://goribucshop.com/#overview


---------------------------------------------------------------------
 STEP 1 - TEST THE KEYS WITH CURL (before writing any code)
---------------------------------------------------------------------
 Ragner:
   curl -s https://ragnergiftcard.com/api/v1/getMe \
     -H "X-API-KEY: YOUR_RAGNER_KEY" -H "Accept: application/json"
   -> expect success:true + your balance

 TH Gamers:
   curl -s https://api.thgamersbot.cc/balance \
     -H "X-API-Key: YOUR_TH_KEY"
   -> expect success:true + balanceUsd

 GORIB:
   curl -s https://api.goribucshop.com/api/v2/profile \
     -H "X-API-Key: YOUR_GORIB_KEY"
   -> expect balance_usd + api_key_hint (a 401 = wrong key)

 If you get IP_ALLOWLIST_REQUIRED / IP_NOT_ALLOWED, add your server IP
 in Telegram. If 401, the key is wrong or has extra spaces.


=====================================================================
 SETUP A - LARAVEL
=====================================================================

A1. ENVIRONMENT VARIABLES  (.env)
---------------------------------------------------------------------
  RAGNER_BASE_URL=https://ragnergiftcard.com/api/v1
  RAGNER_API_KEY=your_ragner_key
  RAGNER_WEBHOOK_SECRET=your_ragner_webhook_secret

  TH_BASE_URL=https://api.thgamersbot.cc
  TH_API_KEY=your_th_key

  GORIB_BASE_URL=https://api.goribucshop.com
  GORIB_API_KEY=your_gorib_key

  NEVER commit .env. Run:  php artisan config:clear  after editing.

A2. CONFIG  (config/services.php)  - add inside the returned array
---------------------------------------------------------------------
  'ragner' => [
      'base_url'       => env('RAGNER_BASE_URL'),
      'key'            => env('RAGNER_API_KEY'),
      'webhook_secret' => env('RAGNER_WEBHOOK_SECRET'),
  ],
  'th' => [
      'base_url' => env('TH_BASE_URL'),
      'key'      => env('TH_API_KEY'),
  ],
  'gorib' => [
      'base_url' => env('GORIB_BASE_URL'),
      'key'      => env('GORIB_API_KEY'),
  ],

A3. DATABASE TABLE  (store every order BEFORE calling the API)
---------------------------------------------------------------------
  php artisan make:migration create_topup_orders_table

  Schema::create('topup_orders', function (Blueprint $t) {
      $t->id();
      $t->string('provider');                 // ragner | th | gorib
      $t->string('idempotency_key')->unique();// UUID (ragner/gorib) or trxid (th)
      $t->string('provider_order_id')->nullable();
      $t->string('product_ref');              // product_id, pid or sku
      $t->string('player_id')->nullable();
      $t->string('status')->default('created');
      $t->decimal('price', 12, 4)->nullable();
      $t->json('delivery')->nullable();       // codes
      $t->json('raw')->nullable();            // last API response
      $t->timestamps();
  });

  php artisan migrate

A4. RAGNER SERVICE  (app/Services/RagnerService.php)
---------------------------------------------------------------------
<?php
namespace App\Services;

use Illuminate\Support\Facades\Http;

class RagnerService
{
    private function client()
    {
        return Http::baseUrl(config('services.ragner.base_url'))
            ->withHeaders(['X-API-KEY' => config('services.ragner.key')])
            ->acceptJson()
            ->timeout(30);
    }

    public function me()                 { return $this->client()->get('/getMe')->json(); }
    public function games()              { return $this->client()->get('/games')->json(); }
    public function categories($gameId)  { return $this->client()->get('/categories', ['game_id' => $gameId])->json(); }
    public function products(array $q=[]){ return $this->client()->get('/products', $q)->json(); }

    public function validatePlayer(array $data)
    {
        return $this->client()->post('/validate-player', $data)->json();
    }

    public function order(array $payload, string $idempotencyKey)
    {
        $res = $this->client()
            ->withHeaders(['X-Idempotency-Key' => $idempotencyKey])
            ->post('/order', $payload);
        return ['http' => $res->status(), 'body' => $res->json()];
    }

    public function orderStatus($id)     { return $this->client()->get("/order/{$id}")->json(); }
    public function orders()             { return $this->client()->get('/orders')->json(); }

    // Steam top-up
    public function steamOptions()       { return $this->client()->get('/steam-topup')->json(); }
    public function steamQuote(array $d) { return $this->client()->post('/steam-topup/quote', $d)->json(); }
    public function steamOrder(string $quoteId, string $key, ?string $cb = null)
    {
        return $this->client()->withHeaders(['X-Idempotency-Key' => $key])
            ->post('/steam-topup/order', array_filter([
                'quote_id' => $quoteId, 'callback_url' => $cb, 'callback_mode' => 'events',
            ]))->json();
    }

    // QR login
    public function qrStatus($id)  { return $this->client()->get("/order/{$id}/qr-login/status")->json(); }
    public function qrScanned($id) { return $this->client()->post("/order/{$id}/qr-login/scanned")->json(); }
    public function qrNew($id)     { return $this->client()->post("/order/{$id}/qr-login/new-qr")->json(); }
    public function qrOtp($id, $otp){ return $this->client()->post("/order/{$id}/qr-login/otp", ['otp' => $otp])->json(); }
    public function qrImage($id, $v)
    {
        // proxy: returns raw JPEG bytes; serve it from YOUR controller
        return $this->client()->get("/order/{$id}/qr-login/preview", ['v' => $v])->body();
    }
}

A5. TH GAMERS SERVICE  (app/Services/ThService.php)
---------------------------------------------------------------------
<?php
namespace App\Services;

use Illuminate\Support\Facades\Http;

class ThService
{
    private function client()
    {
        return Http::baseUrl(config('services.th.base_url'))
            ->withHeaders(['X-API-Key' => config('services.th.key')])
            ->acceptJson()
            ->timeout(30);
    }

    public function services()  { return $this->client()->get('/services')->json(); }
    public function products()  { return $this->client()->get('/products')->json(); }
    public function balance()   { return $this->client()->get('/balance')->json(); }
    public function myIp()      { return $this->client()->get('/my-ip')->json(); }
    public function history($limit = 30) { return $this->client()->get('/history', ['limit' => $limit])->json(); }

    public function order(array $payload)   // must include pid + trxid
    {
        $res = $this->client()->post('/orders', $payload);
        return ['http' => $res->status(), 'body' => $res->json()];
    }

    public function status(string $orderId) { return $this->client()->get("/orders/{$orderId}")->json(); }
}

A5b. GORIB SERVICE  (app/Services/GoribService.php)
---------------------------------------------------------------------
<?php
namespace App\Services;

use Illuminate\Support\Facades\Http;

class GoribService
{
    private function client()
    {
        return Http::baseUrl(config('services.gorib.base_url'))
            ->withHeaders(['X-API-Key' => config('services.gorib.key')])
            ->acceptJson()
            ->timeout(15);
    }

    public function catalog()  { return $this->client()->get('/api/v2/catalog')->json(); }
    public function profile()  { return $this->client()->get('/api/v2/profile')->json(); }

    // $payload = ['sku'=>..., 'quantity'=>1, 'fields'=>['player_id'=>..,'server_id'=>..]]
    // $key     = unique 8-100 chars (letters, numbers, hyphens), e.g. a UUID
    public function order(array $payload, string $key)
    {
        $res = $this->client()
            ->withHeaders(['Idempotency-Key' => $key])
            ->post('/api/v2/orders', $payload);
        return ['http' => $res->status(), 'body' => $res->json()];
    }

    public function status(string $orderId)
    {
        return $this->client()->get("/api/v2/orders/{$orderId}")->json();
    }

    // WARNING: the old key stops working IMMEDIATELY. Update .env right after.
    public function rotateKey() { return $this->client()->post('/api/v2/api-key/rotate')->json(); }
}

A6. ORDER CONTROLLER - SAFE ORDER FLOW
---------------------------------------------------------------------
  php artisan make:controller TopupController

  use Illuminate\Support\Str;
  use App\Models\TopupOrder;   // create with: php artisan make:model TopupOrder

  public function buyRagner(Request $r, \App\Services\RagnerService $ragner)
  {
      $r->validate(['product_id'=>'required|integer','player_id'=>'nullable|string','qty'=>'nullable|integer|min:1']);

      $key = (string) Str::uuid();                       // 1. new key
      $order = TopupOrder::create([                      // 2. save first
          'provider'=>'ragner','idempotency_key'=>$key,
          'product_ref'=>$r->product_id,'player_id'=>$r->player_id,
      ]);

      $res = $ragner->order(array_filter([               // 3. call API
          'product_id'    => (int)$r->product_id,
          'qty'           => $r->qty ?? 1,
          'player_id'     => $r->player_id,
          'callback_url'  => url('/api/webhooks/ragner'),
          'callback_mode' => 'events',
      ]), $key);

      if (($res['body']['success'] ?? false) === true) { // 4. store result
          $order->update([
              'provider_order_id'=>$res['body']['data']['order_id'],
              'status'=>$res['body']['data']['status'],
              'price'=>$res['body']['data']['price'],
              'raw'=>$res['body'],
          ]);
          return response()->json($res['body']['data']);
      }
      $order->update(['status'=>'failed','raw'=>$res['body']]);
      return response()->json($res['body'], 422);
  }

  public function buyTh(Request $r, \App\Services\ThService $th)
  {
      $r->validate(['pid'=>'required|string']);
      $trxid = 'ORD-'.Str::upper(Str::random(12));       // NEW trxid per purchase
      $order = TopupOrder::create([
          'provider'=>'th','idempotency_key'=>$trxid,'product_ref'=>$r->pid,
          'player_id'=>$r->userId,
      ]);

      $res = $th->order(array_filter([
          'pid'=>$r->pid,'trxid'=>$trxid,
          'userId'=>$r->userId,'zoneId'=>$r->zoneId,'serverId'=>$r->serverId,
          'region'=>$r->region,'moreId'=>$r->moreId,'quantity'=>$r->quantity,
      ]));

      $b = $res['body'];
      $order->update([
          'provider_order_id'=>$b['orderId'] ?? null,
          'status'=>$b['status'] ?? 'failed',
          'price'=>$b['amountUsd'] ?? null,
          'delivery'=>$b['codes'] ?? null,
          'raw'=>$b,
      ]);
      return response()->json($b, ($b['orderCreated'] ?? false) ? 200 : 422);
  }

  public function buyGorib(Request $r, \App\Services\GoribService $gorib)
  {
      $r->validate([
          'sku'      => 'required|string',
          'quantity' => 'nullable|integer|min:1',
          'fields'   => 'nullable|array',     // keys = the SKU's required_fields
      ]);

      $key = (string) Str::uuid();                       // 1. new key (8-100 chars)
      $order = TopupOrder::create([                      // 2. save first
          'provider'=>'gorib','idempotency_key'=>$key,
          'product_ref'=>$r->sku,'player_id'=>$r->input('fields.player_id'),
      ]);

      $res = $gorib->order(array_filter([                // 3. call API
          'sku'      => $r->sku,
          'quantity' => (int) ($r->quantity ?? 1),
          'fields'   => $r->fields,
      ]), $key);

      $b = $res['body'] ?? [];
      if ($res['http'] === 200 && isset($b['order_id'])) { // 4. store result
          $order->update([
              'provider_order_id'=>$b['order_id'],
              'status'=>$b['status'],                    // processing | completed
              'price'=>$b['total_price_usd'] ?? null,
              'delivery'=>!empty($b['codes']) ? $b['codes'] : null,
              'raw'=>$b,
          ]);
          return response()->json($b);
      }
      // Error (400/401/402/409/422/503): log the full body. On a timeout or
      // 503 retry with the SAME $key - do not create a new order.
      $order->update(['status'=>'failed','raw'=>$b]);
      return response()->json($b, 422);
  }

A7. POLLING FOR TH GAMERS AND GORIB (neither has webhooks)
---------------------------------------------------------------------
  php artisan make:command PollThOrders

  handle():
    TopupOrder::where('provider','th')->where('status','processing')->each(function ($o) {
        $s = app(\App\Services\ThService::class)->status($o->provider_order_id);
        $o->update(['status'=>$s['status'] ?? $o->status, 'delivery'=>$s['codes'] ?? $o->delivery, 'raw'=>$s]);
    });

  Also in handle() - GORIB (final statuses: completed | partial | failed):
    TopupOrder::where('provider','gorib')->where('status','processing')->each(function ($o) {
        $s = app(\App\Services\GoribService::class)->status($o->provider_order_id);
        $codes = collect($s['items'] ?? [])->pluck('codes')->flatten()->values()->all();
        $o->update([
            'status'   => $s['status'] ?? $o->status,
            'delivery' => $codes ?: $o->delivery,   // partial: only 'done' items have codes
            'raw'      => $s,                        // keep refunded_usd for accounting
        ]);
    });

  app/Console/Kernel.php (or routes/console.php on Laravel 11+):
    $schedule->command('th:poll')->everyMinute();   // keep within 40/s & 200/min

  Run the scheduler on the server (cron):
    * * * * * cd /path/to/project && php artisan schedule:run >> /dev/null 2>&1

A8. RAGNER WEBHOOK RECEIVER
---------------------------------------------------------------------
  routes/api.php:
    Route::post('/webhooks/ragner', [\App\Http\Controllers\RagnerWebhookController::class, 'handle']);

  Exclude from CSRF: it is under /api so it is already CSRF-free.

  Controller:
    public function handle(Request $request)
    {
        $payload  = $request->getContent();                       // RAW body
        $sig      = $request->header('X-GAMEX-Signature', '');
        $computed = 'sha256=' . hash_hmac('sha256', $payload, config('services.ragner.webhook_secret'));
        if (!hash_equals($computed, $sig)) return response('Invalid signature', 401);

        $eventId = $request->header('X-GAMEX-Event-Id');
        if (\Cache::has("rg:$eventId")) return response()->noContent();   // duplicate
        \Cache::put("rg:$eventId", 1, now()->addDay());

        $d = $request->json()->all();
        TopupOrder::where('provider','ragner')
            ->where('provider_order_id', $d['order_id'] ?? 0)
            ->update(['status'=>$d['status'] ?? $d['order_status'] ?? 'processing', 'raw'=>$d]);

        return response()->noContent();     // 2xx quickly
    }

  REQUIREMENTS: callback URL must be PUBLIC HTTPS on port 443, with no
  redirects (use the final URL, e.g. https://yourdomain.com/api/webhooks/ragner).
  Local testing: use a tunnel (e.g. Cloudflare Tunnel or ngrok) to get an
  https URL.

A9. ROUTES (routes/api.php) AND RUN
---------------------------------------------------------------------
  Route::get ('/catalog/ragner', fn(\App\Services\RagnerService $s) => $s->products(request()->query()));
  Route::get ('/catalog/th',     fn(\App\Services\ThService $s)     => $s->products());
  Route::post('/buy/ragner', [TopupController::class,'buyRagner']);
  Route::post('/buy/th',     [TopupController::class,'buyTh']);
  Route::get ('/catalog/gorib', fn(\App\Services\GoribService $s) => $s->catalog());
  Route::post('/buy/gorib',  [TopupController::class,'buyGorib']);

  php artisan serve
  curl http://127.0.0.1:8000/api/catalog/th
  curl http://127.0.0.1:8000/api/catalog/gorib


=====================================================================
 SETUP B - NODE.JS / EXPRESS (MERN backend)
=====================================================================

B1. INSTALL
---------------------------------------------------------------------
  mkdir topup-backend && cd topup-backend
  npm init -y
  npm i express axios dotenv uuid
  (Node 18+; add "type": "module" in package.json to use import)

B2. .env
---------------------------------------------------------------------
  PORT=3000
  RAGNER_BASE_URL=https://ragnergiftcard.com/api/v1
  RAGNER_API_KEY=your_ragner_key
  RAGNER_WEBHOOK_SECRET=your_ragner_webhook_secret
  TH_BASE_URL=https://api.thgamersbot.cc
  TH_API_KEY=your_th_key
  GORIB_BASE_URL=https://api.goribucshop.com
  GORIB_API_KEY=your_gorib_key

B3. server.js
---------------------------------------------------------------------
import 'dotenv/config';
import express from 'express';
import axios from 'axios';
import crypto from 'crypto';
import { v4 as uuid } from 'uuid';

const app = express();

const ragner = axios.create({
  baseURL: process.env.RAGNER_BASE_URL,
  headers: { 'X-API-KEY': process.env.RAGNER_API_KEY, Accept: 'application/json' },
  timeout: 30000,
  validateStatus: () => true,        // handle API errors yourself
});
const th = axios.create({
  baseURL: process.env.TH_BASE_URL,
  headers: { 'X-API-Key': process.env.TH_API_KEY },
  timeout: 30000,
  validateStatus: () => true,
});
const gorib = axios.create({
  baseURL: process.env.GORIB_BASE_URL,
  headers: { 'X-API-Key': process.env.GORIB_API_KEY },
  timeout: 15000,
  validateStatus: () => true,
});

// --- Ragner webhook needs the RAW body, so register it BEFORE express.json()
app.post('/webhooks/ragner', express.raw({ type: 'application/json' }), (req, res) => {
  const sig = req.get('X-GAMEX-Signature') || '';
  const computed = 'sha256=' + crypto
    .createHmac('sha256', process.env.RAGNER_WEBHOOK_SECRET)
    .update(req.body).digest('hex');
  const ok = sig.length === computed.length &&
    crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(computed));
  if (!ok) return res.status(401).send('Invalid signature');

  const event = JSON.parse(req.body.toString());
  // TODO: de-duplicate using req.get('X-GAMEX-Event-Id'), update your DB
  console.log('Ragner event', event.event, event.order_id, event.status);
  res.sendStatus(204);
});

app.use(express.json());

// Catalog
app.get('/catalog/ragner', async (req, res) => {
  const r = await ragner.get('/products', { params: req.query });
  res.status(r.status).json(r.data);
});
app.get('/catalog/th', async (_req, res) => {
  const r = await th.get('/products');
  res.status(r.status).json(r.data);
});

app.get('/catalog/gorib', async (_req, res) => {
  const r = await gorib.get('/api/v2/catalog');
  res.status(r.status).json(r.data);
});

// Buy - Ragner
app.post('/buy/ragner', async (req, res) => {
  const key = uuid();                    // save key + order in DB BEFORE this call
  const r = await ragner.post('/order', req.body, {
    headers: { 'X-Idempotency-Key': key, 'Content-Type': 'application/json' },
  });
  res.status(r.status).json(r.data);
});

// Buy - TH Gamers (pid + trxid required)
app.post('/buy/th', async (req, res) => {
  const trxid = 'ORD-' + uuid().slice(0, 12).toUpperCase();
  const r = await th.post('/orders', { ...req.body, trxid });
  res.status(r.status).json(r.data);
});

// Buy - GORIB (body: { sku, quantity, fields: { player_id, server_id, ... } })
// Save key + order in DB BEFORE this call. On timeout/503 retry with the SAME key.
app.post('/buy/gorib', async (req, res) => {
  const key = uuid();                    // 8-100 chars: letters, numbers, hyphens
  const r = await gorib.post('/api/v2/orders', req.body, {
    headers: { 'Idempotency-Key': key, 'Content-Type': 'application/json' },
  });
  res.status(r.status).json(r.data);     // check r.data.status, not just HTTP 200
});

// Status
app.get('/status/th/:id', async (req, res) => {
  const r = await th.get(`/orders/${req.params.id}`);
  res.status(r.status).json(r.data);
});
app.get('/status/ragner/:id', async (req, res) => {
  const r = await ragner.get(`/order/${req.params.id}`);
  res.status(r.status).json(r.data);
});

app.get('/status/gorib/:id', async (req, res) => {
  const r = await gorib.get(`/api/v2/orders/${req.params.id}`);
  res.status(r.status).json(r.data);   // poll every ~3 s until completed | partial | failed
});

app.listen(process.env.PORT, () => console.log('Running on', process.env.PORT));

B4. RUN
---------------------------------------------------------------------
  node server.js
  curl http://localhost:3000/catalog/th
  curl http://localhost:3000/catalog/gorib

B5. REACT FRONTEND RULE
---------------------------------------------------------------------
  React calls ONLY your backend (/buy/th, /catalog/ragner ...).
  NEVER put RAGNER_API_KEY, TH_API_KEY or GORIB_API_KEY in React / Vite env that
  starts with VITE_ or REACT_APP_ - those are public in the browser.


=====================================================================
 TYPICAL BUSINESS FLOWS
=====================================================================
 FLOW 1 - Ragner voucher (gift card code)
   GET /products?type=voucher -> POST /order {product_id, qty}
   -> webhook COMPLETED or GET /order/{id} -> read data.delivery[] codes

 FLOW 2 - Ragner game top-up
   GET /products?type=topup -> POST /validate-player
   -> show nickname to customer -> POST /order -> wait for COMPLETED
   (Smart Regional products: skip validate-player, order directly,
    use returned price as charged amount)

 FLOW 3 - Ragner Steam wallet
   GET /steam-topup -> POST /steam-topup/quote -> (within ~120s)
   POST /steam-topup/order with quote_id -> webhook / GET /order/{id}

 FLOW 4 - Ragner QR login
   POST /order -> wait qr_login.qr_ready -> proxy /qr-login/preview to
   customer -> POST /scanned -> (if asked) POST /otp -> COMPLETED

 FLOW 5 - TH Gamers top-up
   GET /products (find pid) + GET /services (required fields)
   -> POST /orders {pid, userId, [zoneId|serverId], trxid}
   -> poll GET /orders/:orderId every 3-10 s until completed/cancelled

 FLOW 6 - TH Gamers game key / gift card
   POST /orders {pid, quantity, trxid} -> completed response has codes[]


=====================================================================
 FLOW 7 - GORIB top-up / code (any SKU)
   GET /api/v2/catalog (read sku, required_fields, min/max_quantity,
   available) -> POST /api/v2/orders {sku, quantity, fields} with a new
   Idempotency-Key -> if status = completed, deliver codes[]; if
   processing, poll status_url every ~3 s until completed/partial/failed

 FLOW 8 - GORIB partial or failed order
   status = partial -> deliver only items with status "done" (use their
   codes[]), do NOT auto-retry "error" items, read refunded_usd (already
   returned to your balance) and show the customer the difference.
   status = failed -> nothing delivered, read refunded_usd, show failed.

=====================================================================
 TROUBLESHOOTING
=====================================================================
  401 Unauthorized / INVALID_API_KEY ...... wrong key or wrong header name
                                            (Ragner: X-API-KEY; TH: X-API-Key)
  IP_NOT_ALLOWED / IP_ALLOWLIST_REQUIRED .. add your server IPv4 in Telegram
  INSUFFICIENT_FUNDS / BALANCE ............ top up wallet in Telegram
  IDEMPOTENCY_CONFLICT (409) .............. same key reused with changed body
  DUPLICATE_IN_FLIGHT (429) ............... same trxid still processing; wait
  RATE_LIMIT (429) ........................ stay under 40/s, 200/min; honor Retry-After
  VALIDATION_NOT_AVAILABLE ................ Smart Regional product, order directly
  QUOTE_EXPIRED ........................... request a new Steam quote
  SECURITY_ERROR .......................... callback_url must be public https :443
  Webhook signature fails ................. you used parsed JSON instead of the RAW body
  503 MAINTENANCE ......................... provider paused orders; retry later
  GORIB 401 ............................... wrong/rotated key or wrong header (X-API-Key)
  GORIB 402 ............................... insufficient balance; fund your account
  GORIB 409 ............................... out of stock / ordering closed / idempotency
                                            conflict; refresh catalog, check the key
  GORIB 422 ............................... bad JSON; send every key in required_fields
  GORIB 503 ............................... validation unavailable; retry SAME Idempotency-Key
  GORIB status "partial" ................. deliver 'done' items, use refunded_usd
  Key stopped working after rotate ........ old key dies instantly; update .env


=====================================================================
 GO-LIVE CHECKLIST
=====================================================================
  [ ] Keys only in .env / server secrets, .env in .gitignore
  [ ] All keys tested with /getMe, /balance and /api/v2/profile
  [ ] Server IP allowlisted (TH Gamers)
  [ ] Orders saved in DB before API call (idempotency key / trxid)
  [ ] Webhook endpoint is public HTTPS, verifies HMAC, de-duplicates
  [ ] TH Gamers + GORIB polling job scheduled (cron)
  [ ] Prices/stock/PIDs read from catalog endpoints, cached briefly
  [ ] Low-balance alert (check /getMe and /balance on a schedule)
  [ ] Error handling shows friendly messages, logs full API response
  [ ] GORIB: Idempotency-Key stored per order; partial/failed handled
      (deliver 'done' items only, record refunded_usd); codes never logged
  [ ] Tested with the cheapest product first before real traffic
=====================================================================
 END OF README
=====================================================================
