const REST_BASE_URL = 'https://www.okx.com'

const encodeBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))

async function sign(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return encodeBase64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)))
}

/**
 * OKX REST 统一请求入口。
 * 公开接口不传 credentials；私有接口自动完成 HMAC-SHA256 签名。
 */
async function request(path, { method = 'GET', credentials, body } = {}) {
  const upperMethod = method.toUpperCase()
  const headers = { Accept: 'application/json' }
  let payload

  if (body !== undefined) {
    payload = JSON.stringify(body)
    headers['Content-Type'] = 'application/json'
  }

  if (credentials) {
    if (!credentials.apiKey || !credentials.secretKey || !credentials.passphrase) {
      throw new Error('请先配置 OKX API Key')
    }
    const timestamp = new Date().toISOString()
    const signature = await sign(
      credentials.secretKey,
      timestamp + upperMethod + path + (payload || ''),
    )
    headers['OK-ACCESS-KEY'] = credentials.apiKey
    headers['OK-ACCESS-SIGN'] = signature
    headers['OK-ACCESS-TIMESTAMP'] = timestamp
    headers['OK-ACCESS-PASSPHRASE'] = credentials.passphrase
  }

  const response = await fetch(REST_BASE_URL + path, {
    method: upperMethod,
    headers,
    body: payload,
  })
  const result = await response.json()
  if (!response.ok || result.code !== '0') {
    throw new Error(result.msg || result.data?.[0]?.sMsg || 'OKX 请求失败')
  }
  return result.data || []
}

// 公共 REST 接口
export async function getSwapInstruments() {
  const [instruments, tickers] = await Promise.all([
    request('/api/v5/public/instruments?instType=SWAP'),
    request('/api/v5/market/tickers?instType=SWAP'),
  ])

  const lastMap = new Map(tickers.map(ticker => [ticker.instId, Number(ticker.last)]))
  const activeInstruments = instruments.filter(
    item => item.instId.endsWith('-USDT-SWAP') && item.state === 'live',
  )

  // 与 Tampermonkey 脚本保持一致：逐个合约查询 isolated 模式的杠杆档位。
  // 控制请求启动频率，避免公开接口触发频率限制。
  let lastTierRequestAt = 0
  const getMaxLeverage = async (instrument) => {
    const now = Date.now()
    const wait = Math.max(0, 200 - (now - lastTierRequestAt))
    if (wait) await new Promise(resolve => setTimeout(resolve, wait))
    lastTierRequestAt = Date.now()

    const instFamily = instrument.instFamily || instrument.instId.replace(/-SWAP$/, '')
    const query = new URLSearchParams({
      instFamily,
      instId: instrument.instId,
      instType: 'SWAP',
      tdMode: 'isolated',
    })
    const tiers = await request(`/api/v5/public/position-tiers?${query.toString()}`)
    const maxLeverages = tiers
      .map(tier => Number(tier.maxLever))
      .filter(value => Number.isFinite(value) && value > 0)

    if (!maxLeverages.length) {
      throw new Error(`未获取到 ${instrument.instId} 的最高杠杆档位`)
    }
    return Math.max(...maxLeverages)
  }

  const enriched = await Promise.all(activeInstruments.map(async instrument => {
    const [lever, price] = await Promise.all([
      getMaxLeverage(instrument),
      Promise.resolve(lastMap.get(instrument.instId) || 0),
    ])
    const minSzVal = (
      Number(instrument.minSz) *
      Number(instrument.ctVal) *
      Number(instrument.ctMult || 1) *
      price
    ) / lever
    const tickSize = String(instrument.tickSz)
    const dotIndex = tickSize.indexOf('.')
    const dp = dotIndex < 0 ? 0 : tickSize.length - dotIndex - 1

    return {
      ...instrument,
      price,
      dp,
      minValue: minSzVal,
      close10: (price * 0.1) / lever,
      close20: (price * 0.2) / lever,
      close30: (price * 0.3) / lever,
      close40: (price * 0.4) / lever,
      close50: (price * 0.5) / lever,
      close100: price / lever,
    }
  }))

  return enriched
}

// 私有 REST 接口
export function getPositions(credentials) {
  return request('/api/v5/account/positions?instType=SWAP', { credentials })
}

export function getBalance(credentials) {
  return request('/api/v5/account/balance?ccy=USDT', { credentials })
}

export async function getPendingAlgoOrders(credentials) {
  const results = await Promise.allSettled([
    request('/api/v5/trade/orders-algo-pending?ordType=conditional&instType=SWAP', { credentials }),
    request('/api/v5/trade/orders-algo-pending?ordType=oco&instType=SWAP', { credentials }),
  ])
  return results
    .filter(result => result.status === 'fulfilled')
    .flatMap(result => result.value || [])
}

export function setLeverage(credentials, params) {
  return request('/api/v5/account/set-leverage', {
    method: 'POST',
    credentials,
    body: params,
  })
}

export function placeOrder(credentials, order) {
  return request('/api/v5/trade/order', {
    method: 'POST',
    credentials,
    body: order,
  })
}

export function closePosition(credentials, params) {
  return request('/api/v5/trade/close-position', {
    method: 'POST',
    credentials,
    body: params,
  })
}
