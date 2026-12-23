import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'

const REST = 'https://www.okx.com'
const PUBLIC_WS = 'wss://ws.okx.com:8443/ws/v5/business'
const PRIVATE_WS = 'wss://ws.okx.com:8443/ws/v5/private'
const WINDOWS = [20, 40, 60, 90, 120, 180, 300]
const THRESHOLDS = [10, 15, 20, 25, 30, 50]
const MAX_CANDLES = 300

const fmtPrice = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return '-'
  if (n >= 1000) return n.toFixed(2)
  if (n >= 1) return n.toFixed(4)
  if (n >= 0.001) return n.toFixed(6)
  return n.toPrecision(5)
}
const fmtRate = (v) => Number.isFinite(Number(v)) ? `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%` : '-'
const coinName = (id) => id?.replace('-USDT-SWAP', '') || '-'
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))

async function sign(secret, message) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)))
}
async function privateRequest(credentials, method, path, body) {
  if (!credentials.apiKey || !credentials.secretKey || !credentials.passphrase) throw new Error('请先配置 OKX API Key')
  const timestamp = new Date().toISOString()
  const payload = body ? JSON.stringify(body) : ''
  const signature = await sign(credentials.secretKey, timestamp + method.toUpperCase() + path + payload)
  const response = await fetch(REST + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'OK-ACCESS-KEY': credentials.apiKey, 'OK-ACCESS-SIGN': signature, 'OK-ACCESS-TIMESTAMP': timestamp, 'OK-ACCESS-PASSPHRASE': credentials.passphrase },
    body: body ? payload : undefined,
  })
  const result = await response.json()
  if (!response.ok || result.code !== '0') throw new Error(result.msg || result.data?.[0]?.sMsg || 'OKX 请求失败')
  return result.data
}

function ExtremeChart({ candles, instId, positions = [], algoOrders = [], onRefresh }) {
  const canvasRef = useRef(null)
  const activePositions = positions.filter(p => p.instId === instId && Number(p.pos) !== 0)
  const activeAlgoOrders = algoOrders.filter(o => o.instId === instId && ['live', 'effective', 'partially_effective'].includes(o.state || 'live'))
  const referenceLines = activePositions.flatMap(p => [
    { price: Number(p.avgPx), label: (p.posSide === 'short' || (p.posSide !== 'long' && Number(p.pos) < 0) ? '空单开仓 ' : '多单开仓 ') + fmtPrice(p.avgPx), color: p.posSide === 'short' || (p.posSide !== 'long' && Number(p.pos) < 0) ? '#ef5967' : '#16c784', dash: [7, 4], width: 1.5 },
    { price: Number(p.liqPx), label: '强平 ' + fmtPrice(p.liqPx), color: '#d49b43', dash: [3, 4], width: 1 },
  ]).concat(activeAlgoOrders.flatMap(o => [
    { price: Number(o.tpTriggerPx), label: '止盈触发 ' + fmtPrice(o.tpTriggerPx), color: '#35c99a', dash: [5, 3], width: 1.3 },
    { price: Number(o.slTriggerPx), label: '止损触发 ' + fmtPrice(o.slTriggerPx), color: '#ff6573', dash: [5, 3], width: 1.3 },
    { price: Number(o.triggerPx), label: (o.side === 'buy' ? '买入触发 ' : '卖出触发 ') + fmtPrice(o.triggerPx), color: '#b48cf0', dash: [2, 3], width: 1 },
  ])).filter(x => x.price > 0 && Number.isFinite(x.price))

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const draw = () => {
      const rect = canvas.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.max(1, rect.width * dpr)
      canvas.height = Math.max(1, rect.height * dpr)
      const ctx = canvas.getContext('2d')
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const w = rect.width, h = rect.height
      ctx.fillStyle = '#10151e'; ctx.fillRect(0, 0, w, h)
      const pad = { left: 12, right: 100, top: 18, bottom: 24 }
      const cw = w - pad.left - pad.right, ch = h - pad.top - pad.bottom
      ctx.strokeStyle = '#263142'; ctx.lineWidth = 1
      for (let i = 0; i <= 4; i++) {
        const y = pad.top + ch * i / 4
        ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(w - pad.right, y); ctx.stroke()
      }
      if (!candles.length) {
        ctx.fillStyle = '#8994a5'; ctx.font = '13px sans-serif'; ctx.fillText('等待 candle1s 数据...', 20, 35)
        return
      }
      const visible = candles.slice(-Math.max(20, Math.floor(cw / 6)))
      const highs = visible.map(c => c.high), lows = visible.map(c => c.low)
      const referencePrices = referenceLines.map(x => x.price)
      let max = Math.max(...highs, ...referencePrices), min = Math.min(...lows, ...referencePrices)
      if (max === min) { max *= 1.001; min *= .999 }
      const extra = (max - min) * .08; max += extra; min -= extra
      const yOf = p => pad.top + (max - p) / (max - min) * ch
      const step = cw / visible.length, bodyW = Math.max(2, Math.min(9, step * .65))
      visible.forEach((c, i) => {
        const x = pad.left + i * step + step / 2
        const up = c.close >= c.open
        const color = up ? '#16c784' : '#ea3943'
        ctx.strokeStyle = color; ctx.fillStyle = color
        ctx.beginPath(); ctx.moveTo(x, yOf(c.high)); ctx.lineTo(x, yOf(c.low)); ctx.stroke()
        const top = yOf(Math.max(c.open, c.close)), bottom = yOf(Math.min(c.open, c.close))
        ctx.fillRect(x - bodyW / 2, top, bodyW, Math.max(1, bottom - top))
      })

      // Draw position, liquidation and pending TP/SL trigger reference lines.
      referenceLines.forEach(line => {
        const y = yOf(line.price)
        ctx.save()
        ctx.strokeStyle = line.color
        ctx.lineWidth = line.width
        ctx.setLineDash(line.dash)
        ctx.beginPath()
        ctx.moveTo(pad.left, y)
        ctx.lineTo(w - pad.right, y)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.font = '10px sans-serif'
        const label = line.label
        const labelWidth = Math.min(pad.right - 5, ctx.measureText(label).width + 10)
        ctx.fillStyle = line.color
        ctx.fillRect(w - labelWidth - 3, y - 9, labelWidth, 18)
        ctx.fillStyle = '#081018'
        ctx.textAlign = 'center'
        ctx.fillText(label, w - labelWidth / 2 - 3, y + 4)
        ctx.restore()
      })

      ctx.fillStyle = '#9aa6b2'; ctx.font = '11px monospace'; ctx.textAlign = 'right'
      for (let i = 0; i <= 4; i++) ctx.fillText(fmtPrice(max - (max - min) * i / 4), w - 6, pad.top + ch * i / 4 + 4)
      ctx.textAlign = 'left'
      const first = visible[0], last = visible[visible.length - 1]
      ctx.fillText(new Date(first.ts).toLocaleTimeString(), pad.left, h - 6)
      ctx.textAlign = 'right'; ctx.fillText(new Date(last.ts).toLocaleTimeString(), w - pad.right, h - 6)
      const price = last.close, py = yOf(price)
      ctx.strokeStyle = '#d8a94a'; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(pad.left, py); ctx.lineTo(w - pad.right, py); ctx.stroke(); ctx.setLineDash([])
      ctx.fillStyle = '#d8a94a'; ctx.fillRect(w - pad.right + 2, py - 9, pad.right - 4, 18)
      ctx.fillStyle = '#111'; ctx.textAlign = 'center'; ctx.fillText(fmtPrice(price), w - pad.right / 2, py + 4)
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [candles, activePositions, activeAlgoOrders, referenceLines])

  const last = candles[candles.length - 1]
  return <section className="panel chart-panel">
    <div className="panel-head">
      <div><strong>{coinName(instId)}</strong><span className="muted"> / USDT 永续 · 1秒K线</span></div>
      <div className="chart-price">{last ? fmtPrice(last.close) : '等待行情'}</div>
      <button onClick={onRefresh}>刷新</button>
    </div>
    <div className="chart-meta"><span>开 {fmtPrice(last?.open)}</span><span>高 <i className="up">{fmtPrice(last?.high)}</i></span><span>低 <i className="down">{fmtPrice(last?.low)}</i></span><span>收 {fmtPrice(last?.close)}</span><span>{candles.length} 根</span></div>
    {(activePositions.length > 0 || activeAlgoOrders.length > 0) && <div className="chart-position-summary">{activePositions.map((p, i) => {
      const short = p.posSide === 'short' || (p.posSide !== 'long' && Number(p.pos) < 0)
      const pnl = Number(p.upl || 0)
      return <span key={p.instId + p.posSide + i} className={short ? 'down' : 'up'}>{short ? '空单' : '多单'} · 数量 {p.pos} · 均价 {fmtPrice(p.avgPx)} · 浮盈 {pnl >= 0 ? '+' : ''}{pnl.toFixed(4)} USDT{Number(p.liqPx) > 0 ? ' · 强平 ' + fmtPrice(p.liqPx) : ''}</span>
    })}
      {activeAlgoOrders.map((o, i) => <span key={o.algoId || o.ordId || i} className="algo-summary">
        {o.ordType === 'oco' ? 'OCO' : '条件委托'} · {o.side === 'buy' ? '买入' : o.side === 'sell' ? '卖出' : ''}
        {Number(o.tpTriggerPx) > 0 ? ' · 止盈 ' + fmtPrice(o.tpTriggerPx) : ''}
        {Number(o.slTriggerPx) > 0 ? ' · 止损 ' + fmtPrice(o.slTriggerPx) : ''}
        {Number(o.triggerPx) > 0 && !Number(o.tpTriggerPx) && !Number(o.slTriggerPx) ? ' · 触发 ' + fmtPrice(o.triggerPx) : ''}
      </span>)}
    </div>}
    <canvas ref={canvasRef} className="chart-canvas" />
  </section>
}
export default function App() {
  const [instId, setInstId] = useState('BTC-USDT-SWAP')
  const [instruments, setInstruments] = useState([])
  const [coinMap, setCoinMap] = useState({})
  const [windowSec, setWindowSec] = useState(20)
  const [sort, setSort] = useState('lever')
  const [tab, setTab] = useState('up')
  const [maxRows, setMaxRows] = useState(15)
  const [alertEnabled, setAlertEnabled] = useState(false)
  const [threshold, setThreshold] = useState(25)
  const [wsStatus, setWsStatus] = useState('初始化中')
  const [updatedAt, setUpdatedAt] = useState('')
  const [credentials, setCredentials] = useState(() => {
    try { return JSON.parse(localStorage.getItem('okxmini-credentials') || '{}') } catch { return {} }
  })
  const [showSettings, setShowSettings] = useState(false)
  const [positions, setPositions] = useState([])
  const [algoOrders, setAlgoOrders] = useState([])
  const [accountMsg, setAccountMsg] = useState('未连接交易账户')
  const [tradeSide, setTradeSide] = useState('buy')
  const [orderType, setOrderType] = useState('market')
  const [orderSize, setOrderSize] = useState('0.01')
  const [limitPrice, setLimitPrice] = useState('')
  const [leverage, setLeverage] = useState('10')
  const [busy, setBusy] = useState(false)
  const [tradeMsg, setTradeMsg] = useState('')
  const [balance, setBalance] = useState(null)
  const [showSecret, setShowSecret] = useState(false)
  const wsRef = useRef(null)
  const coinMapRef = useRef({})
  const cooldownRef = useRef(new Map())
  const soundRef = useRef(null)

  const updateCandles = useCallback((id, rows) => {
    const prev = coinMapRef.current
    const coin = prev[id] || { instId: id, lever: null, candles: [] }
    const candles = [...coin.candles]
    for (const row of rows) {
      const candle = { ts: Number(row[0]), open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]) }
      if (!Number.isFinite(candle.ts) || candle.low <= 0 || candle.high <= 0) continue
      const last = candles[candles.length - 1]
      if (last?.ts === candle.ts) candles[candles.length - 1] = candle
      else if (!last || candle.ts > last.ts) candles.push(candle)
      else {
        const index = candles.findIndex(x => x.ts === candle.ts)
        if (index >= 0) candles[index] = candle
      }
    }
    coinMapRef.current[id] = { ...coin, candles: candles.slice(-MAX_CANDLES) }
  }, [])

  const loadPublic = useCallback(async () => {
    try {
      const response = await fetch(REST + '/api/v5/public/instruments?instType=SWAP')
      const json = await response.json()
      if (json.code !== '0') throw new Error(json.msg)
      const list = json.data.filter(x => x.instId.endsWith('-USDT-SWAP') && x.state === 'live')
      setInstruments(list)
      const next = { ...coinMapRef.current }
        list.forEach(x => { next[x.instId] = next[x.instId] || { instId: x.instId, lever: Number(x.lever) || null, candles: [] }; next[x.instId].lever = Number(x.lever) || null })
        coinMapRef.current = next
        setCoinMap(next)
      setWsStatus('合约加载完成')
    } catch (e) { setWsStatus('合约加载失败: ' + e.message) }
  }, [])

  useEffect(() => { loadPublic() }, [loadPublic])
  useEffect(() => {
    const timer = setInterval(() => {
      setCoinMap({ ...coinMapRef.current })
      setUpdatedAt(new Date().toLocaleTimeString())
    }, 500)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!instruments.length) return
    let stopped = false
    let socket
    let reconnect
    let heartbeat
    const connect = () => {
      if (stopped) return
      setWsStatus('连接行情...')
      socket = new WebSocket(PUBLIC_WS)
      wsRef.current = socket
      socket.onopen = async () => {
        setWsStatus('行情已连接')
        heartbeat = setInterval(() => { if (socket.readyState === WebSocket.OPEN) socket.send('ping') }, 25000)
        for (let i = 0; i < instruments.length; i += 50) {
          if (stopped || socket.readyState !== WebSocket.OPEN) break
          socket.send(JSON.stringify({ op: 'subscribe', args: instruments.slice(i, i + 50).map(x => ({ channel: 'candle1s', instId: x.instId })) }))
          await new Promise(resolve => setTimeout(resolve, 350))
        }
      }
      socket.onmessage = event => {
        if (event.data === 'pong') return
        try {
          const data = JSON.parse(event.data)
          if (data.arg?.channel !== 'candle1s' || !data.data) return
          updateCandles(data.arg.instId, data.data)
        } catch (e) { console.warn('行情解析失败', e) }
      }
      socket.onerror = () => setWsStatus('行情连接异常')
      socket.onclose = () => {
        clearInterval(heartbeat)
        if (!stopped) { setWsStatus('行情断开，重连中'); reconnect = setTimeout(connect, 3000) }
      }
    }
    connect()
    return () => { stopped = true; clearTimeout(reconnect); clearInterval(heartbeat); if (socket) { socket.onclose = null; socket.close() } }
  }, [instruments, updateCandles])

  const rankings = useMemo(() => {
    const up = [], down = []
    let ready = 0
    for (const coin of Object.values(coinMap)) {
      if (coin.candles.length < windowSec) continue
      const rows = coin.candles.slice(-windowSec)
      let high = -Infinity, low = Infinity, hi = -1, lo = -1
      rows.forEach((c, i) => { if (c.high > high) { high = c.high; hi = i } if (c.low < low) { low = c.low; lo = i } })
      if (hi < 0 || lo < 0 || hi === lo) continue
      const direction = lo < hi ? 'up' : 'down'
      const rate = direction === 'up' ? (high - low) / low * 100 : (low - high) / high * 100
      const lev = Number(coin.lever)
      const item = { instId: coin.instId, direction, rate, lever: lev, leverRate: Number.isFinite(lev) && lev > 0 ? rate * lev : null, high, low, highTs: rows[hi].ts, lowTs: rows[lo].ts }
      ready++
      ;(direction === 'up' ? up : down).push(item)
    }
    const metric = x => sort === 'lever' ? (x.leverRate == null ? -Infinity : Math.abs(x.leverRate)) : Math.abs(x.rate)
    up.sort((a, b) => metric(b) - metric(a))
    down.sort((a, b) => metric(b) - metric(a))
    return { up, down, ready }
  }, [coinMap, windowSec, sort])

  const topUp = rankings.up[0], topDown = rankings.down[0]
  useEffect(() => {
    if (!alertEnabled) return
    for (const [label, item] of [['上涨最多', topUp], ['下跌最多', topDown]]) {
      if (!item) continue
      const metric = sort === 'lever' ? item.leverRate : item.rate
      if (!Number.isFinite(metric) || Math.abs(metric) < threshold) continue
      const key = [label, item.instId, windowSec, sort].join(':')
      const now = Date.now(), last = cooldownRef.current.get(key) || 0
      if (now - last < 5000) continue
      cooldownRef.current.set(key, now)
      setTradeMsg(`⚡ ${label}: ${item.instId} ${fmtRate(metric)}`)
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext
        if (Ctx) {
          const ctx = soundRef.current || new Ctx(); soundRef.current = ctx
          const oscillator = ctx.createOscillator(), gain = ctx.createGain()
          oscillator.frequency.value = 880; gain.gain.value = .08
          oscillator.connect(gain); gain.connect(ctx.destination); oscillator.start(); oscillator.stop(ctx.currentTime + .16)
        }
      } catch {}
    }
  }, [alertEnabled, topUp, topDown, sort, threshold, windowSec])

  const refreshAccount = useCallback(async () => {
    if (!credentials.apiKey) return
    try {
      const [p, b] = await Promise.all([
        privateRequest(credentials, 'GET', '/api/v5/account/positions?instType=SWAP'),
        privateRequest(credentials, 'GET', '/api/v5/account/balance?ccy=USDT'),
      ])
      setPositions(p.filter(x => Number(x.pos) !== 0))
      const algoResults = await Promise.allSettled([
        privateRequest(credentials, 'GET', '/api/v5/trade/orders-algo-pending?ordType=conditional&instType=SWAP'),
        privateRequest(credentials, 'GET', '/api/v5/trade/orders-algo-pending?ordType=oco&instType=SWAP'),
      ])
      const nextAlgoOrders = algoResults.filter(x => x.status === 'fulfilled').flatMap(x => x.value || [])
      setAlgoOrders(nextAlgoOrders)
      setBalance(b?.[0]?.details?.find(x => x.ccy === 'USDT')?.availBal ?? '-')
      setAccountMsg('账户已连接')
    } catch (e) { setAccountMsg('账户错误: ' + e.message) }
  }, [credentials])

  useEffect(() => {
    if (!credentials.apiKey) return
    refreshAccount()
    const timer = setInterval(refreshAccount, 3000)
    return () => clearInterval(timer)
  }, [credentials, refreshAccount])

  const saveCredentials = () => {
    localStorage.setItem('okxmini-credentials', JSON.stringify(credentials))
    setShowSettings(false)
    refreshAccount()
  }
  const placeOrder = async () => {
    setBusy(true); setTradeMsg('')
    try {
      await privateRequest(credentials, 'POST', '/api/v5/account/set-leverage', { instId, lever: leverage, mgnMode: 'cross' })
      if (orderType === 'limit' && !(Number(limitPrice) > 0)) throw new Error('限价单请输入有效委托价格')
      const order = { instId, tdMode: 'cross', side: tradeSide, ordType: orderType, sz: orderSize }
      if (orderType === 'limit') order.px = limitPrice
      const data = await privateRequest(credentials, 'POST', '/api/v5/trade/order', order)
      setTradeMsg('下单成功，订单号: ' + data?.[0]?.ordId)
      refreshAccount()
    } catch (e) { setTradeMsg('下单失败: ' + e.message) }
    finally { setBusy(false) }
  }
  const closePosition = async (position) => {
    if (!window.confirm(`确定市价平仓 ${position.instId}？`)) return
    setBusy(true)
    try {
      await privateRequest(credentials, 'POST', '/api/v5/trade/close-position', { instId: position.instId, mgnMode: position.mgnMode || 'cross', posSide: position.posSide || 'net' })
      setTradeMsg('平仓请求已提交'); refreshAccount()
    } catch (e) { setTradeMsg('平仓失败: ' + e.message) }
    finally { setBusy(false) }
  }

  const selectedCandles = coinMap[instId]?.candles || []
  const list = tab === 'up' ? rankings.up : rankings.down
  const metric = item => sort === 'lever' ? item.leverRate : item.rate

  return <main className="app-shell">
    <header className="topbar"><div className="brand">OKX<span> MINI</span></div><div className="top-status"><span className={wsStatus.includes('已连接') ? 'dot online' : 'dot'} />{wsStatus}<span className="account-status">{accountMsg}</span></div><button onClick={() => setShowSettings(true)}>API 设置</button></header>
    <div className="workspace">
      <div className="left-column">
        <ExtremeChart candles={selectedCandles} instId={instId} positions={positions} algoOrders={algoOrders} onRefresh={() => loadPublic()} />
        <section className="panel trade-panel">
          <div className="panel-head"><strong>交易下单</strong><span className="muted">当前合约: {instId}</span><span className="balance">可用 USDT: {balance ?? '-'}</span></div>
          <div className="order-controls">
            <div className="side-switch"><button className={tradeSide === 'buy' ? 'selected-buy' : ''} onClick={() => setTradeSide('buy')}>买入 / 做多</button><button className={tradeSide === 'sell' ? 'selected-sell' : ''} onClick={() => setTradeSide('sell')}>卖出 / 做空</button></div>
            <label>类型<select value={orderType} onChange={e => setOrderType(e.target.value)}><option value="market">市价</option><option value="limit">限价</option></select></label>
            <label>数量<input value={orderSize} onChange={e => setOrderSize(e.target.value)} /></label>
            {orderType === 'limit' && <label>委托价格<input value={limitPrice} onChange={e => setLimitPrice(e.target.value)} placeholder="价格" /></label>}
            <label>杠杆<select value={leverage} onChange={e => setLeverage(e.target.value)}>{[1,2,3,5,10,20,25,50,75,100].map(x => <option key={x}>{x}</option>)}</select></label>
            <button className="submit-order" disabled={busy} onClick={placeOrder}>{busy ? '处理中...' : '提交订单'}</button>
          </div>
          <div className="muted small">下单使用全仓模式；数量单位为合约张数，请先确认合约面值和最小下单量。</div>
          {tradeMsg && <div className="trade-message">{tradeMsg}</div>}
        </section>
        <section className="panel positions-panel">
          <div className="panel-head"><strong>当前持仓</strong><span className="muted">{positions.length} 个持仓 · 3 秒刷新</span><button onClick={refreshAccount}>刷新</button></div>
          <div className="table-scroll"><table className="positions-table"><thead><tr><th>合约</th><th>方向</th><th>持仓量</th><th>开仓均价</th><th>标记价格</th><th>未实现收益</th><th>收益率</th><th>操作</th></tr></thead><tbody>
            {positions.map(p => {
              const pnl = Number(p.upl), margin = Number(p.margin)
              return <tr key={p.instId + p.posSide} onClick={() => setInstId(p.instId)}><td>{p.instId}</td><td className={p.pos > 0 ? 'up' : 'down'}>{p.posSide === 'short' || p.pos < 0 ? '空' : '多'}</td><td>{p.pos}</td><td>{fmtPrice(p.avgPx)}</td><td>{fmtPrice(p.markPx)}</td><td className={pnl >= 0 ? 'up' : 'down'}>{pnl.toFixed(4)}</td><td className={pnl >= 0 ? 'up' : 'down'}>{margin > 0 ? (pnl / margin * 100).toFixed(2) + '%' : '-'}</td><td><button disabled={busy} onClick={e => { e.stopPropagation(); closePosition(p) }}>市价平仓</button></td></tr>
            })}
            {!positions.length && <tr><td colSpan="8" className="empty">暂无持仓，连接 API 后自动显示</td></tr>}
          </tbody></table></div>
        </section>
      </div>
      <section className="panel ranking-panel">
        <div className="ranking-title"><div><strong>⚡ 秒级涨跌幅 & 最大杠杆排行榜</strong><span className="muted">全市场 USDT 永续 · candle1s</span></div><span className="muted">{instruments.length} 合约</span></div>
        <div className="toolbar">
          <label>周期<select value={windowSec} onChange={e => setWindowSec(Number(e.target.value))}>{WINDOWS.map(x => <option key={x} value={x}>{x} 秒</option>)}</select></label>
          <label>排序<select value={sort} onChange={e => setSort(e.target.value)}><option value="lever">杠杆波动率</option><option value="price">价格涨跌幅</option></select></label>
          <label>数量<select value={maxRows} onChange={e => setMaxRows(Number(e.target.value))}>{[5,10,15,20,30].map(x => <option key={x}>{x}</option>)}</select></label>
          <button className={alertEnabled ? 'alert-on' : ''} onClick={() => { setAlertEnabled(x => !x); cooldownRef.current.clear() }}>提醒: {alertEnabled ? '开' : '关'}</button>
          <select value={threshold} onChange={e => { setThreshold(Number(e.target.value)); cooldownRef.current.clear() }}>{THRESHOLDS.map(x => <option key={x} value={x}>≥{x}%</option>)}</select>
        </div>
        <div className="stats"><div><small>监控合约</small><b>{instruments.length}</b></div><div><small>有效数据</small><b>{rankings.ready}</b></div><div><small>上涨数量</small><b className="up">{rankings.up.length}</b></div><div><small>下跌数量</small><b className="down">{rankings.down.length}</b></div></div>
        <div className="extreme-cards">
          <button className="extreme-card" onClick={() => topUp && setInstId(topUp.instId)}><span><small>🚀 上涨最多</small><b>{topUp ? coinName(topUp.instId) : '-'}</b></span><span className="up"><b>{topUp ? fmtRate(metric(topUp)) : '-'}</b><small>{topUp ? `价格 ${fmtRate(topUp.rate)} · ${topUp.lever || '-'}x` : '-'}</small></span></button>
          <button className="extreme-card" onClick={() => topDown && setInstId(topDown.instId)}><span><small>📉 下跌最多</small><b>{topDown ? coinName(topDown.instId) : '-'}</b></span><span className="down"><b>{topDown ? fmtRate(metric(topDown)) : '-'}</b><small>{topDown ? `价格 ${fmtRate(topDown.rate)} · ${topDown.lever || '-'}x` : '-'}</small></span></button>
        </div>
        <div className="tabs"><button className={tab === 'up' ? 'active' : ''} onClick={() => setTab('up')}>🚀 上涨排行榜 ({rankings.up.length})</button><button className={tab === 'down' ? 'active' : ''} onClick={() => setTab('down')}>📉 下跌排行榜 ({rankings.down.length})</button></div>
        <div className="rank-table-wrap"><table className="rank-table"><thead><tr><th>合约</th><th onClick={() => setSort('price')} className={sort === 'price' ? 'active-sort' : ''}>涨跌幅 {sort === 'price' ? '↓' : ''}</th><th>最大杠杆</th><th onClick={() => setSort('lever')} className={sort === 'lever' ? 'active-sort' : ''}>杠杆波动 {sort === 'lever' ? '↓' : ''}</th><th>最高价</th><th>最低价</th></tr></thead><tbody>
          {list.slice(0, maxRows).map((item, i) => <tr key={item.instId} className={instId === item.instId ? 'selected-row' : ''} onClick={() => setInstId(item.instId)} title={`高点时间 ${new Date(item.highTs).toLocaleTimeString()} / 低点时间 ${new Date(item.lowTs).toLocaleTimeString()}`}><td className="coin-cell">{i + 1}. {coinName(item.instId)}</td><td className={item.rate >= 0 ? 'up' : 'down'}>{fmtRate(item.rate)}</td><td>{item.lever ? item.lever + 'x' : '-'}</td><td className={item.leverRate >= 0 ? 'up' : 'down'}>{fmtRate(item.leverRate)}</td><td>{fmtPrice(item.high)}</td><td>{fmtPrice(item.low)}</td></tr>)}
          {!list.length && <tr><td colSpan="6" className="empty">等待秒级行情数据积累...</td></tr>}
        </tbody></table></div>
        <footer>更新: {updatedAt || '等待数据'} <span>OKX Public WebSocket</span></footer>
      </section>
    </div>
    {showSettings && <div className="modal-backdrop" onClick={() => setShowSettings(false)}><div className="settings-modal" onClick={e => e.stopPropagation()}><div className="panel-head"><strong>OKX API 配置</strong><button onClick={() => setShowSettings(false)}>关闭</button></div><p className="warning">请仅使用开启读取和交易权限、且限制 IP 的 API Key。密钥仅保存在当前浏览器 localStorage，前端直连存在泄露风险，建议使用独立小额账户。</p><label>API Key<input value={credentials.apiKey || ''} onChange={e => setCredentials({ ...credentials, apiKey: e.target.value })} /></label><label>Secret Key<input type={showSecret ? 'text' : 'password'} value={credentials.secretKey || ''} onChange={e => setCredentials({ ...credentials, secretKey: e.target.value })} /></label><label>Passphrase<input type={showSecret ? 'text' : 'password'} value={credentials.passphrase || ''} onChange={e => setCredentials({ ...credentials, passphrase: e.target.value })} /></label><label className="check-label"><input type="checkbox" checked={showSecret} onChange={e => setShowSecret(e.target.checked)} />显示密钥</label><div className="modal-actions"><button onClick={() => { localStorage.removeItem('okxmini-credentials'); setCredentials({}); setPositions([]); setAlgoOrders([]); setBalance(null); setAccountMsg('未连接交易账户'); setShowSettings(false) }}>清除本机密钥</button><button className="submit-order" onClick={saveCredentials}>保存并连接</button></div></div></div>}
  </main>
}