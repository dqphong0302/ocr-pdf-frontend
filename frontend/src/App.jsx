import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import DOMPurify from 'dompurify'
import { marked } from 'marked'

// ── Configuration ─────────────────────────────────────
const LEGACY_BACKEND_URL = 'https://smartpdf.phongdang.io.vn'
const DEFAULT_BACKEND_URL = window.location.origin
const MAX_PAGES_PER_JOB = 5
const MAX_DAILY_RUNS = 5

const STEPS = [
  { num: 1, label: 'Tải lên' },
  { num: 2, label: 'Chọn trang' },
  { num: 3, label: 'Xử lý OCR' },
  { num: 4, label: 'Kết quả' },
]

// ── Device Fingerprint & Machine ID Helper ───────────────
function getOrCreateDeviceId() {
  const STORAGE_KEY = 'smartpdf_device_id_v1'
  try {
    let devId = localStorage.getItem(STORAGE_KEY)
    if (devId && devId.length >= 16) return devId

    // Try cookie backup
    const match = document.cookie.match(/smartpdf_did=([^;]+)/)
    if (match && match[1] && match[1].length >= 16) {
      localStorage.setItem(STORAGE_KEY, match[1])
      return match[1]
    }

    // Generate Hardware Profile Fingerprint Hash
    const screenInfo = `${window.screen.width}x${window.screen.height}x${window.screen.colorDepth}@${window.devicePixelRatio || 1}`
    const cpuCores = navigator.hardwareConcurrency || 2
    const ram = navigator.deviceMemory || 4
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    const lang = navigator.language || 'en'

    // Canvas 2D fingerprinting
    let canvasHash = 'c0'
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 200
      canvas.height = 50
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.textBaseline = 'top'
        ctx.font = '14px Arial'
        ctx.fillStyle = '#f60'
        ctx.fillRect(125, 1, 62, 20)
        ctx.fillStyle = '#069'
        ctx.fillText('SmartPDF OCR', 2, 15)
        ctx.fillStyle = 'rgba(102, 204, 0, 0.7)'
        ctx.fillText('SmartPDF OCR', 4, 17)
        const str = canvas.toDataURL()
        let hash = 0
        for (let i = 0; i < str.length; i++) {
          hash = ((hash << 5) - hash) + str.charCodeAt(i)
          hash |= 0
        }
        canvasHash = Math.abs(hash).toString(16)
      }
    } catch {}

    // Random Entropy Suffix
    const randPart = Math.random().toString(36).substring(2, 10) + Date.now().toString(36)
    const combined = `${screenInfo}|${cpuCores}|${ram}|${tz}|${lang}|${canvasHash}`

    // Hash the combined hardware profile
    let fpHash = 0
    for (let i = 0; i < combined.length; i++) {
      fpHash = ((fpHash << 5) - fpHash) + combined.charCodeAt(i)
      fpHash |= 0
    }
    const fpHex = Math.abs(fpHash).toString(16).padStart(8, '0')

    const newDevId = `mach_${fpHex}_${randPart}`
    localStorage.setItem(STORAGE_KEY, newDevId)
    // Also save in cookie for 365 days
    document.cookie = `smartpdf_did=${newDevId}; max-age=${365 * 24 * 3600}; path=/; SameSite=Lax`
    return newDevId
  } catch {
    return 'mach_' + Math.random().toString(36).substring(2, 15)
  }
}

// ── Quota Helpers ─────────────────────────────────────
function getTodayStr() {
  const d = new Date()
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function getQuota() {
  try {
    const raw = localStorage.getItem('smartpdf_quota_v1')
    const today = getTodayStr()
    if (!raw) {
      return { date: today, used: 0, maxDaily: MAX_DAILY_RUNS, history: [] }
    }
    const data = JSON.parse(raw)
    if (data.date !== today) {
      const updated = { date: today, used: 0, maxDaily: MAX_DAILY_RUNS, history: data.history || [] }
      localStorage.setItem('smartpdf_quota_v1', JSON.stringify(updated))
      return updated
    }
    return data
  } catch {
    return { date: getTodayStr(), used: 0, maxDaily: MAX_DAILY_RUNS, history: [] }
  }
}

function recordQuotaUsage(jobInfo) {
  const current = getQuota()
  const today = getTodayStr()
  const historyItem = {
    job_id: jobInfo.job_id,
    filename: jobInfo.filename,
    pages: jobInfo.pages || 0,
    timestamp: Date.now(),
    method: jobInfo.method || 'auto'
  }
  const updated = {
    date: today,
    used: (current.date === today ? current.used : 0) + 1,
    maxDaily: MAX_DAILY_RUNS,
    history: [historyItem, ...(current.history || [])].slice(0, 50)
  }
  localStorage.setItem('smartpdf_quota_v1', JSON.stringify(updated))
  return updated
}

function formatTimeUntilMidnight() {
  const now = new Date()
  const midnight = new Date(now)
  midnight.setHours(24, 0, 0, 0)
  const diffMs = midnight - now
  if (diffMs <= 0) return '00:00:00'
  const hours = Math.floor(diffMs / (1000 * 60 * 60))
  const mins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60))
  const secs = Math.floor((diffMs % (1000 * 60)) / 1000)
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export default function App() {
  // ── Backend Config ────────────────────────────────────
  const [backendUrl, setBackendUrl] = useState(() => {
    const saved = localStorage.getItem('smartpdf_backend_url')
    return !saved || saved === LEGACY_BACKEND_URL ? DEFAULT_BACKEND_URL : saved
  })
  const [backendHealth, setBackendHealth] = useState({ status: 'checking', ping: null })
  const [session, setSession] = useState({ checking: true, username: null })
  const [authBusy, setAuthBusy] = useState(false)
  const [authError, setAuthError] = useState('')
  const usesDefaultBackend = backendUrl.replace(/\/+$/, '') === DEFAULT_BACKEND_URL
  const canUseOcr = !usesDefaultBackend || Boolean(session.username)
  const [showQuotaModal, setShowQuotaModal] = useState(false)
  const [showSettingsModal, setShowSettingsModal] = useState(false)

  // ── Quota State ───────────────────────────────────────
  const [quota, setQuota] = useState(getQuota)
  const [resetCountdown, setResetCountdown] = useState(formatTimeUntilMidnight)
  const remainingRuns = Math.max(0, MAX_DAILY_RUNS - quota.used)

  // ── Theme State (Standard PhongDang UI) ───────────────
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem('smartpdf_theme') || localStorage.getItem('pdui_theme')
    if (saved) return saved
    return 'light'
  })

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
    }
    localStorage.setItem('smartpdf_theme', theme)
    localStorage.setItem('pdui_theme', theme)
  }, [theme])

  const toggleTheme = () => setTheme(prev => prev === 'dark' ? 'light' : 'dark')

  // ── Workflow App State ────────────────────────────────
  const [step, setStep] = useState(1)
  const [job, setJob] = useState(null)
  const [analysis, setAnalysis] = useState(null)
  const [selectedPages, setSelectedPages] = useState(new Set())
  const [forceMethod, setForceMethod] = useState('auto')
  const [extractImages, setExtractImages] = useState(false)
  const [lightboxUrl, setLightboxUrl] = useState(null)
  const [pageResults, setPageResults] = useState({})
  const [processing, setProcessing] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [summary, setSummary] = useState(null)
  const [elapsed, setElapsed] = useState(0)
  const [dragOver, setDragOver] = useState(false)
  const [previewPage, setPreviewPage] = useState(null)
  const [copied, setCopied] = useState(false)
  const [toastMessage, setToastMessage] = useState(null)
  const [viewMode, setViewMode] = useState('markdown') // 'markdown' | 'text' | 'html' | 'raw_md' | 'json'
  const [searchQuery, setSearchQuery] = useState('')
  const [isSharedView, setIsSharedView] = useState(false)
  const [shareUrl, setShareUrl] = useState(null)
  const [showDashboard, setShowDashboard] = useState(false)
  const [dashboardJobs, setDashboardJobs] = useState([])
  const [dashboardLoading, setDashboardLoading] = useState(false)
  const [customBackendInput, setCustomBackendInput] = useState(backendUrl)

  const fileInput = useRef(null)
  const wsRef = useRef(null)
  const timerRef = useRef(null)
  const pollingRef = useRef(null)

  // ── Toast Helper ──────────────────────────────────────
  const showToast = useCallback((msg, duration = 3000) => {
    setToastMessage(msg)
    setTimeout(() => {
      setToastMessage(prev => prev === msg ? null : prev)
    }, duration)
  }, [])

  // ── Helper: Format API URL & Request Headers ─────────
  const getApiUrl = useCallback((path) => {
    const base = backendUrl.replace(/\/+$/, '')
    const cleanPath = path.startsWith('/') ? path : `/${path}`
    return `${base}${cleanPath}`
  }, [backendUrl])

  const getHeaders = useCallback((extra = {}) => {
    return {
      'X-Device-Id': getOrCreateDeviceId(),
      ...extra,
    }
  }, [])

  // ── Check Server Health & Sync Device Quota ───────────
  const checkHealth = useCallback(async () => {
    const start = Date.now()
    try {
      const res = await fetch(getApiUrl('/api/health'), {
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      })
      if (res.ok && (await res.json()).status === 'ok') {
        setBackendHealth({ status: 'online', ping: Date.now() - start })
        if (!canUseOcr) return
        // Sync server-side device quota
        try {
          const qRes = await fetch(getApiUrl('/api/quota/status'), {
            headers: getHeaders(),
            signal: AbortSignal.timeout(5000),
            cache: 'no-store',
            credentials: 'include',
          })
          if (qRes.status === 401 && usesDefaultBackend) {
            setSession({ checking: false, username: null })
          } else if (qRes.ok) {
            const serverQuota = await qRes.json()
            if (serverQuota && typeof serverQuota.used === 'number') {
              setQuota(prev => {
                const maxUsed = Math.max(prev.used || 0, serverQuota.used)
                const updated = { ...prev, used: maxUsed, device_id: serverQuota.client_id }
                localStorage.setItem('smartpdf_quota_v1', JSON.stringify(updated))
                return updated
              })
            }
          }
        } catch (e) {
          console.warn('Quota sync warning:', e)
        }
      } else {
        setBackendHealth({ status: 'error', ping: null })
      }
    } catch (err) {
      console.warn('Backend ping failed:', err)
      setBackendHealth({ status: 'offline', ping: null })
    }
  }, [getApiUrl, getHeaders, canUseOcr, usesDefaultBackend])

  useEffect(() => {
    checkHealth()
    const interval = setInterval(checkHealth, 30000)
    return () => clearInterval(interval)
  }, [checkHealth])

  useEffect(() => {
    if (!usesDefaultBackend) return
    const controller = new AbortController()
    fetch('/api/auth/check', {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      cache: 'no-store',
    }).then(async (response) => {
      const data = response.ok ? await response.json() : null
      if (!controller.signal.aborted) {
        setSession({ checking: false, username: data?.username || null })
      }
    }).catch(() => {
      if (!controller.signal.aborted) setSession({ checking: false, username: null })
    })
    return () => controller.abort()
  }, [usesDefaultBackend])

  // ── Countdown Timer for Daily Quota Reset ──────────────
  useEffect(() => {
    const timer = setInterval(() => {
      setResetCountdown(formatTimeUntilMidnight())
      const currentQuota = getQuota()
      if (currentQuota.date !== quota.date || currentQuota.used !== quota.used) {
        setQuota(currentQuota)
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [quota])

  // ── Global Lightbox hook ──────────────────────────────
  useEffect(() => {
    window.openLightbox = (url) => setLightboxUrl(url)
    return () => { delete window.openLightbox }
  }, [])

  // ── Hash routing (Dashboard & Shared View) ────────────
  useEffect(() => {
    if (!canUseOcr) return
    const loadFromHash = async () => {
      const hash = window.location.hash

      if (hash === '#/dashboard') {
        setShowDashboard(true)
        setDashboardLoading(true)
        try {
          const res = await fetch(getApiUrl('/api/jobs'), {
            headers: getHeaders(),
            credentials: 'include'
          })
          if (res.ok) {
            setDashboardJobs(await res.json())
          }
        } catch {}
        setDashboardLoading(false)
        return
      }

      setShowDashboard(false)

      const match = hash.match(/^#\/view\/(.+)$/)
      if (!match) return

      const jobId = match[1]
      try {
        const res = await fetch(getApiUrl(`/api/jobs/${jobId}?include_text=true`), {
          headers: getHeaders(),
          credentials: 'include'
        })
        if (!res.ok) throw new Error('Not found')
        const data = await res.json()

        setJob({ job_id: data.job_id, filename: data.filename })
        setAnalysis({ total_pages: data.total_pages, pages: [] })
        setElapsed(data.elapsed_time || 0)
        setSummary(data.summary)
        setIsSharedView(true)

        const pr = {}
        const sel = new Set()
        for (const [num, page] of Object.entries(data.pages || {})) {
          const n = parseInt(num)
          pr[n] = page
          sel.add(n)
        }
        setPageResults(pr)
        setSelectedPages(sel)
        setStep(4)
        setShareUrl(window.location.href)
      } catch {
        showToast('Không tìm thấy kết quả OCR này hoặc link đã hết hạn.')
      }
    }

    loadFromHash()
    window.addEventListener('hashchange', loadFromHash)
    return () => window.removeEventListener('hashchange', loadFromHash)
  }, [getApiUrl, showToast, canUseOcr])

  const handleSaveSettings = () => {
    const trimmedUrl = customBackendInput.trim().replace(/\/+$/, '')
    localStorage.setItem('smartpdf_backend_url', trimmedUrl || DEFAULT_BACKEND_URL)
    setBackendUrl(trimmedUrl || DEFAULT_BACKEND_URL)
    setShowSettingsModal(false)
    showToast('Đã cập nhật địa chỉ Backend Server!')
  }

  // ── Step 1: Upload ────────────────────────────────────
  const handleUpload = useCallback(async (file) => {
    if (!canUseOcr) return
    if (!file || !file.name.toLowerCase().endsWith('.pdf')) {
      showToast('Vui lòng chọn file PDF (.pdf)')
      return
    }

    if (remainingRuns <= 0) {
      setShowQuotaModal(true)
      showToast('Bạn đã dùng hết 5/5 lượt OCR miễn phí hôm nay. Vui lòng quay lại vào ngày mai.')
      return
    }

    setUploading(true)
    setJob(null)
    setAnalysis(null)
    setPageResults({})
    setSummary(null)
    setElapsed(0)

    const form = new FormData()
    form.append('file', file)

    try {
      const res = await fetch(getApiUrl('/api/upload'), {
        method: 'POST',
        headers: getHeaders(),
        body: form,
        credentials: 'include',
      })

      if (!res.ok) {
        if (res.status === 401 && usesDefaultBackend) {
          setSession({ checking: false, username: null })
          showToast('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.')
          return
        }
        let msg = `Tải lên thất bại (${res.status})`
        try {
          const d = await res.json()
          msg = d.detail || msg
        } catch {}
        throw new Error(msg)
      }

      const data = await res.json()
      setJob(data)
      setAnalysis(data.analysis)

      // Auto-select up to 5 pages
      const allPages = (data.analysis.pages || []).map(p => p.page_num)
      const initialSelection = new Set(allPages.slice(0, MAX_PAGES_PER_JOB))
      setSelectedPages(initialSelection)

      if (allPages.length > MAX_PAGES_PER_JOB) {
        showToast(`Tài liệu có ${allPages.length} trang. Hệ thống đã tự động chọn 5 trang đầu tiên (Tối đa 5 trang/lần).`)
      }

      setStep(2)
    } catch (e) {
      showToast('Lỗi tải lên: ' + (e.message || 'Không thể kết nối máy chủ OCR'))
    }
    setUploading(false)
  }, [getApiUrl, getHeaders, remainingRuns, showToast, canUseOcr, usesDefaultBackend])

  const onDrop = useCallback((e) => {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files[0]
    if (file) handleUpload(file)
  }, [handleUpload])

  // ── Step 2: Page Selection ────────────────────────────
  const togglePage = (num) => {
    setSelectedPages(prev => {
      const next = new Set(prev)
      if (next.has(num)) {
        next.delete(num)
      } else {
        if (next.size >= MAX_PAGES_PER_JOB) {
          showToast(`Bạn chỉ có thể chọn tối đa ${MAX_PAGES_PER_JOB} trang mỗi lần OCR. Vui lòng bỏ chọn trang khác trước.`, 3000)
          return prev
        }
        next.add(num)
      }
      return next
    })
  }

  const selectFirst5 = () => {
    if (!analysis) return
    const pages = analysis.pages.slice(0, MAX_PAGES_PER_JOB).map(p => p.page_num)
    setSelectedPages(new Set(pages))
    showToast(`Đã chọn ${pages.length} trang đầu tiên`)
  }

  const selectScanned = () => {
    if (!analysis) return
    const scanned = analysis.pages.filter(p => p.classification !== 'digital').map(p => p.page_num)
    const clamped = scanned.slice(0, MAX_PAGES_PER_JOB)
    setSelectedPages(new Set(clamped))
    showToast(`Đã chọn ${clamped.length} trang scan`)
  }

  const selectAll = () => {
    if (!analysis) return
    const clamped = analysis.pages.slice(0, MAX_PAGES_PER_JOB).map(p => p.page_num)
    setSelectedPages(new Set(clamped))
    if (analysis.pages.length > MAX_PAGES_PER_JOB) {
      showToast(`Đã chọn 5 trang đầu tiên (Tối đa 5 trang/lần)`)
    }
  }

  const selectNone = () => setSelectedPages(new Set())

  const selectInvert = () => {
    if (!analysis) return
    const inverted = []
    analysis.pages.forEach(p => {
      if (!selectedPages.has(p.page_num)) inverted.push(p.page_num)
    })
    const clamped = inverted.slice(0, MAX_PAGES_PER_JOB)
    setSelectedPages(new Set(clamped))
  }

  // ── Step 3: OCR Process ───────────────────────────────
  const startOcr = async () => {
    if (!job) return

    if (remainingRuns <= 0) {
      setShowQuotaModal(true)
      showToast('Bạn đã dùng hết 5 lượt OCR miễn phí hôm nay. Vui lòng quay lại vào ngày mai.')
      return
    }

    if (selectedPages.size > MAX_PAGES_PER_JOB) {
      showToast(`Vui lòng chỉ chọn tối đa ${MAX_PAGES_PER_JOB} trang mỗi lần OCR.`)
      return
    }

    setProcessing(true)
    setElapsed(0)
    setStep(3)

    const start = Date.now()
    timerRef.current = setInterval(() => {
      setElapsed(((Date.now() - start) / 1000).toFixed(1))
    }, 100)

    // Construct WebSocket URL
    let wsBase = backendUrl.replace(/^http/, 'ws').replace(/\/+$/, '')
    const wsUrl = `${wsBase}/ws/${job.job_id}`
    let wsSucceeded = false

    try {
      const ws = new WebSocket(wsUrl)
      wsRef.current = ws

      ws.onopen = () => { wsSucceeded = true }

      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data)
          if (msg.type === 'page_update') {
            setPageResults(prev => ({ ...prev, [msg.page.page_num]: msg.page }))
            if (msg.summary) setSummary(msg.summary)
          } else if (msg.type === 'job_update') {
            if (msg.summary) setSummary(msg.summary)
            if (msg.status === 'completed' || msg.status === 'failed') {
              finishOcrProcess(msg.status, msg.elapsed_time)
            }
          } else if (msg.type === 'init') {
            if (msg.job && msg.job.pages) {
              const pr = {}
              for (const [num, page] of Object.entries(msg.job.pages)) {
                pr[parseInt(num)] = page
              }
              setPageResults(pr)
              if (msg.job.summary) setSummary(msg.job.summary)
            }
          }
        } catch {}
      }

      ws.onerror = () => startPollingFallback(job.job_id)
      ws.onclose = () => {
        if (!wsSucceeded) startPollingFallback(job.job_id)
      }
    } catch {
      startPollingFallback(job.job_id)
    }

    // Trigger OCR HTTP request
    const params = new URLSearchParams()
    params.set('mode', 'custom')
    for (const p of selectedPages) params.append('pages', p)
    if (forceMethod !== 'auto') params.set('force_method', forceMethod)
    if (extractImages) params.set('extract_images', 'true')

    try {
      const res = await fetch(getApiUrl(`/api/ocr/${job.job_id}?${params}`), {
        method: 'POST',
        headers: getHeaders(),
        credentials: 'include',
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.detail || 'Khởi chạy OCR thất bại')
      }

      // Record Quota Usage (5 per day)
      const updatedQuota = recordQuotaUsage({
        job_id: job.job_id,
        filename: job.filename,
        pages: selectedPages.size,
        method: forceMethod
      })
      setQuota(updatedQuota)

      // Fallback polling after 3s if still in processing state
      setTimeout(() => {
        if (processing && !pollingRef.current) {
          startPollingFallback(job.job_id)
        }
      }, 3000)

    } catch (e) {
      showToast('Lỗi OCR: ' + e.message)
      setProcessing(false)
      if (timerRef.current) clearInterval(timerRef.current)
      if (pollingRef.current) clearInterval(pollingRef.current)
      setStep(2)
    }
  }

  // ── Polling Fallback ──────────────────────────────────
  const startPollingFallback = (jobId) => {
    if (pollingRef.current) return
    pollingRef.current = setInterval(async () => {
      try {
        const res = await fetch(getApiUrl(`/api/jobs/${jobId}?include_text=true`), {
          headers: getHeaders(),
          credentials: 'include'
        })
        if (res.ok) {
          const data = await res.json()
          if (data.pages) {
            const pr = {}
            for (const [num, p] of Object.entries(data.pages)) {
              pr[parseInt(num)] = p
            }
            setPageResults(pr)
          }
          if (data.summary) setSummary(data.summary)
          if (data.status === 'completed' || data.status === 'failed') {
            finishOcrProcess(data.status, data.elapsed_time)
          }
        }
      } catch {}
    }, 1000)
  }

  const finishOcrProcess = (status, finalElapsed) => {
    setProcessing(false)
    if (timerRef.current) clearInterval(timerRef.current)
    if (pollingRef.current) clearInterval(pollingRef.current)
    if (wsRef.current) wsRef.current.close()
    if (finalElapsed) setElapsed(finalElapsed)

    setStep(4)

    if (status === 'completed') {
      const url = `${window.location.origin}${window.location.pathname}#/view/${job.job_id}`
      window.history.replaceState(null, '', `#/view/${job.job_id}`)
      setShareUrl(url)
      showToast('OCR hoàn tất thành công!')
    } else {
      showToast('Quá trình OCR hoàn thành.')
    }
  }

  // ── Download Helpers ──────────────────────────────────
  const download = (format) => {
    if (!job) return
    const url = getApiUrl(`/api/download/${job.job_id}?format=${format}`)
    window.open(url, '_blank')
  }

  // ── Copy Helpers ──────────────────────────────────────
  const copyText = (text) => {
    if (!text) return
    navigator.clipboard.writeText(text)
    setCopied(true)
    showToast('Đã sao chép vào bộ nhớ tạm!')
    setTimeout(() => setCopied(false), 2000)
  }

  // ── Set Initial Preview Page ──────────────────────────
  useEffect(() => {
    if (step === 4 && previewPage === null) {
      const pages = [...selectedPages].sort((a, b) => a - b)
      const first = pages.find(n => pageResults[n] && pageResults[n].text)
      if (first) setPreviewPage(first)
      else if (pages.length > 0) setPreviewPage(pages[0])
    }
  }, [step, selectedPages, pageResults, previewPage])

  // ── Cleanup ───────────────────────────────────────────
  useEffect(() => {
    return () => {
      if (wsRef.current) wsRef.current.close()
      if (timerRef.current) clearInterval(timerRef.current)
      if (pollingRef.current) clearInterval(pollingRef.current)
    }
  }, [])

  // ── Reset ─────────────────────────────────────────────
  const resetAll = () => {
    if (wsRef.current) wsRef.current.close()
    if (timerRef.current) clearInterval(timerRef.current)
    if (pollingRef.current) clearInterval(pollingRef.current)
    setStep(1)
    setJob(null)
    setAnalysis(null)
    setSelectedPages(new Set())
    setPageResults({})
    setSummary(null)
    setElapsed(0)
    setPreviewPage(null)
    setShareUrl(null)
    setIsSharedView(false)
    setShowDashboard(false)
    setSearchQuery('')
    window.history.replaceState(null, '', window.location.pathname)
  }

  const loadDashboard = () => {
    window.location.hash = '#/dashboard'
  }

  const signIn = async (event) => {
    event.preventDefault()
    setAuthBusy(true)
    setAuthError('')
    const form = new FormData(event.currentTarget)
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: form.get('username'), password: form.get('password') }),
        signal: AbortSignal.timeout(10000),
      })
      if (response.status === 401) {
        setAuthError('Sai tên đăng nhập hoặc mật khẩu.')
        return
      }
      if (response.status === 429) {
        setAuthError('Bạn đã thử quá nhiều lần. Vui lòng thử lại sau.')
        return
      }
      if (!response.ok) throw new Error('Login request failed')
      const data = await response.json()
      if (!data.username) throw new Error('Login response missing username')
      if (job) resetAll()
      setDashboardJobs([])
      setSession({ checking: false, username: data.username })
    } catch {
      setAuthError('Không thể đăng nhập lúc này. Vui lòng thử lại.')
    } finally {
      setAuthBusy(false)
    }
  }

  const signOut = async () => {
    setAuthBusy(true)
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
      })
      if (!response.ok) throw new Error('Logout request failed')
      setSession({ checking: false, username: null })
      setDashboardJobs([])
      resetAll()
    } catch {
      showToast('Không thể đăng xuất lúc này. Vui lòng thử lại.')
    } finally {
      setAuthBusy(false)
    }
  }

  const deleteJob = async (jobId) => {
    if (!confirm('Bạn có chắc muốn xóa dự án OCR này?')) return
    try {
      await fetch(getApiUrl(`/api/jobs/${jobId}`), {
        method: 'DELETE',
        headers: getHeaders(),
        credentials: 'include'
      })
      setDashboardJobs(prev => prev.filter(j => j.job_id !== jobId))
      showToast('Đã xóa dự án thành công')
    } catch {
      showToast('Lỗi khi xóa dự án')
    }
  }

  const formatTime = (ts) => {
    if (!ts) return '—'
    return new Date(ts * 1000).toLocaleString('vi-VN', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    })
  }

  // ── Computed ──────────────────────────────────────────
  const completedCount = summary?.completed || 0
  const totalCount = summary?.total || selectedPages.size || 0
  const progressPercent = totalCount > 0 ? Math.min(100, Math.round((completedCount / totalCount) * 100)) : 0
  const resultPages = useMemo(() => {
    return [...selectedPages].sort((a, b) => a - b).filter(n => pageResults[n] && pageResults[n].method !== 'skipped')
  }, [selectedPages, pageResults])

  const currentResult = previewPage ? pageResults[previewPage] : null

  const renderedMarkdownHtml = useMemo(() => {
    if (!currentResult?.text) return ''
    try {
      return DOMPurify.sanitize(marked.parse(currentResult.text))
    } catch {
      return currentResult.text
    }
  }, [currentResult])

  const filteredTextContent = useMemo(() => {
    if (!currentResult?.text) return ''
    return currentResult.text
  }, [currentResult])

  return (
    <div className="app" id="main-content">
      {/* ── Header / Topbar (PhongDang UI Standard) ────────────────── */}
      <header className="header pd-header">
        <div className="container header-inner pd-container pd-header__inner">
          <a 
            href="https://phongdang.io.vn" 
            className="brand-link pd-brand" 
            onClick={(e) => { e.preventDefault(); resetAll(); }}
            title="Smart PDF OCR — phongdang.io.vn"
          >
            <div className="brand-icon pd-brand__icon">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                <polyline points="14 2 14 8 20 8"></polyline>
                <line x1="16" y1="13" x2="8" y2="13"></line>
                <line x1="16" y1="17" x2="8" y2="17"></line>
                <polyline points="10 9 9 9 8 9"></polyline>
              </svg>
            </div>
            <div>
              <span className="brand-title pd-brand__title">Smart PDF OCR</span>
              <span className="brand-sub pd-brand__subtitle">Trích xuất văn bản & Số hóa tài liệu PDF</span>
            </div>
          </a>

          <div className="header-actions pd-header__actions">
            {/* Server Connection Status */}
            <button 
              type="button"
              className={`btn-theme server-status-pill ${backendHealth.status}`} 
              onClick={() => setShowSettingsModal(true)}
              title={`Backend: ${backendUrl} (${backendHealth.status === 'online' ? `${backendHealth.ping}ms` : 'Offline'})`}
            >
              <span className="status-dot" />
              <span className="status-label">
                {backendHealth.status === 'online' ? 'Server OK' : backendHealth.status === 'checking' ? 'Connecting...' : 'Offline'}
              </span>
            </button>

            {/* Daily Quota Badge */}
            {canUseOcr && <button
              type="button"
              className={`btn-theme quota-pill free ${remainingRuns === 0 ? 'empty' : remainingRuns <= 2 ? 'low' : ''}`}
              onClick={() => setShowQuotaModal(true)}
              title="Nhấn để xem chi tiết hạn mức hôm nay (5 lượt/ngày, 5 trang/lần)"
            >
              <span className="quota-icon"><svg className="pd-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg></span>
              <span><strong>{remainingRuns}/{MAX_DAILY_RUNS}</strong> lượt</span>
            </button>}

            {/* Active Job Stats */}
            {canUseOcr && job && (
              <>
                <div className="header-stat hide-mobile" title={job.filename}>
                  <span className="icon"></span>
                  <span className="stat-truncate">{job.filename}</span>
                </div>
                <div className="header-stat hide-mobile">
                  <span className="icon"></span>
                  <span>{analysis?.total_pages || selectedPages.size} trang</span>
                </div>
              </>
            )}

            {/* History */}
            {canUseOcr && <button type="button" className="btn-theme" onClick={loadDashboard} title="Lịch sử dự án OCR">
              <span><svg className="pd-icon" viewBox="0 0 24 24" aria-hidden="true"><rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg></span>
              <span className="hide-mobile">Lịch sử</span>
            </button>}
            {usesDefaultBackend && session.username && (
              <button type="button" className="btn-theme" onClick={signOut} disabled={authBusy || uploading || processing}>
                Đăng xuất
              </button>
            )}

            {/* Settings */}
            <button type="button" className="btn-theme" onClick={() => setShowSettingsModal(true)} title="Cài đặt kết nối backend">
              <span><svg className="pd-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg></span>
            </button>

            {/* Theme Toggle (Standard PhongDang UI) */}
            <button type="button" className="btn-theme" onClick={toggleTheme} title="Chuyển chế độ Sáng / Tối">
              {theme === 'dark'
                ? <svg className="pd-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
                : <svg className="pd-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>}
              <span className="hide-mobile">{theme === 'dark' ? 'Sáng' : 'Tối'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* ── Toast Notification Banner ─────────────────── */}
      {toastMessage && (
        <div className="toast-notification-banner animate-fade-in">
          <span className="toast-text">{toastMessage}</span>
          <button className="toast-close" onClick={() => setToastMessage(null)}>&times;</button>
        </div>
      )}

      <main id="main-content" className="smartpdf-main pd-main">
        <h1 className="pd-sr-only">Smart PDF OCR</h1>
        {/* ── Dashboard Mode (#/dashboard) ─────────────── */}
        {!canUseOcr ? (
          <section className="modal-card auth-card" aria-labelledby="auth-title">
            <div className="modal-header"><h3 id="auth-title">Đăng nhập Smart PDF OCR</h3></div>
            {session.checking ? (
              <p className="modal-body" role="status">Đang kiểm tra phiên đăng nhập…</p>
            ) : (
              <form className="modal-body" onSubmit={signIn}>
                <div className="form-group">
                  <label htmlFor="auth-username">Tên đăng nhập</label>
                  <input id="auth-username" name="username" autoComplete="username" required />
                </div>
                <div className="form-group">
                  <label htmlFor="auth-password">Mật khẩu</label>
                  <input id="auth-password" name="password" type="password" autoComplete="current-password" required />
                </div>
                {authError && <p className="auth-error" role="alert">{authError}</p>}
                <button type="submit" className="btn primary" disabled={authBusy}>
                  {authBusy ? 'Đang đăng nhập…' : 'Đăng nhập'}
                </button>
              </form>
            )}
          </section>
        ) : showDashboard ? (
        <div className="main-content">
          <div className="dashboard-container">
            <div className="dashboard-header">
              <div>
                <h2>Lịch sử & Dự án OCR</h2>
                <p className="dashboard-sub">Danh sách các tài liệu đã được xử lý và lưu trữ trên máy chủ</p>
              </div>
              <div className="dashboard-actions">
                <button className="btn secondary" onClick={() => window.location.hash = ''}>
                  ← Quay lại
                </button>
                <button className="btn primary" onClick={resetAll}>
                  Tải file mới
                </button>
              </div>
            </div>

            {dashboardLoading ? (
              <div className="state-empty">
                <span className="spinner spinner-lg" />
                <p>Đang tải danh sách từ máy chủ...</p>
              </div>
            ) : dashboardJobs.length === 0 ? (
              <div className="state-empty">
                <div className="empty-icon"></div>
                <h3>Chưa có tài liệu nào</h3>
                <p>Hãy tải lên tài liệu PDF đầu tiên để bắt đầu trích xuất OCR chất lượng cao.</p>
                <button className="btn primary" onClick={resetAll} style={{ marginTop: 16 }}>
                  Bắt đầu ngay
                </button>
              </div>
            ) : (
              <div className="dashboard-grid">
                {dashboardJobs.map(j => (
                  <div key={j.job_id} className="dashboard-card glass-card">
                    <div className="dashboard-card-header">
                      <span className="dashboard-filename" title={j.filename}>{j.filename}</span>
                      <span className={`badge ${j.status === 'completed' ? 'success' : j.status === 'processing' ? 'warning' : j.status === 'failed' ? 'error' : ''}`}>
                        {j.status === 'completed' ? 'Hoàn thành' : j.status === 'processing' ? '⏳ Đang chạy' : j.status === 'failed' ? 'Lỗi' : '⏸ Chờ'}
                      </span>
                    </div>
                    <div className="dashboard-card-meta">
                      <span>{j.total_pages || 0} trang</span>
                      {j.elapsed_time > 0 && <span>⏱ {j.elapsed_time}s</span>}
                      <span>{formatTime(j.created_at)}</span>
                    </div>
                    {j.summary && j.status === 'completed' && (
                      <div className="dashboard-card-summary">
                        {j.summary.methods?.digital > 0 && <span className="method-chip digital">{j.summary.methods.digital} digital</span>}
                        {j.summary.methods?.tesseract > 0 && <span className="method-chip tess">{j.summary.methods.tesseract} OCR</span>}
                        {j.summary.methods?.vision > 0 && <span className="method-chip vision">{j.summary.methods.vision} Vision AI</span>}
                        {j.summary.avg_confidence > 0 && <span className="method-chip conf">{j.summary.avg_confidence}%</span>}
                      </div>
                    )}
                    <div className="dashboard-card-actions">
                      {j.status === 'completed' && (
                        <button className="btn primary small" onClick={() => { window.location.hash = `#/view/${j.job_id}` }}>
                          Xem kết quả
                        </button>
                      )}
                      <button className="btn ghost small" onClick={() => deleteJob(j.job_id)}>
                        Xóa
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* ── Stepper Navigation ────────────────────── */}
          {job && (
            <div className="stepper">
              {STEPS.map((s, i) => (
                <div key={s.num} className="step-wrapper">
                  <div className={`step-item ${step === s.num ? 'active' : ''} ${step > s.num ? 'completed' : ''}`}>
                    <div className="step-num">{step > s.num ? '✓' : s.num}</div>
                    <span className="step-label">{s.label}</span>
                  </div>
                  {i < STEPS.length - 1 && (
                    <div className={`step-connector ${step > s.num ? 'active' : ''}`} />
                  )}
                </div>
              ))}
            </div>
          )}

          {/* ── Main Workflow ─────────────────────────── */}
          <div className="main-content">
            {/* ── STEP 1: UPLOAD ──────────────────────── */}
            {step === 1 && (
              <div className="upload-step-container">
                <div className="hero-banner">
                  <span className="hero-tag">Intelligent PDF OCR</span>
                  <h2>Trích xuất Văn bản & Dữ liệu từ PDF</h2>
                  <p className="hero-desc">
                    Tự động nhận diện Digital Text, Tesseract OCR Tiếng Việt và Vision AI. Hỗ trợ xuất Markdown, Word, TXT, HTML & JSON.
                  </p>
                </div>

                <div
                  className={`upload-card ${dragOver ? 'drag-over' : ''} ${uploading ? 'uploading' : ''}`}
                  onClick={() => !uploading && fileInput.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={onDrop}
                >
                  <div className="upload-icon-wrapper">
                    {uploading ? <span className="spinner spinner-xl" /> : <span className="upload-cloud-icon"><svg className="pd-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg></span>}
                  </div>
                  <h3>{uploading ? 'Đang tải & phân tích PDF...' : 'Kéo thả file PDF vào đây hoặc bấm để chọn'}</h3>
                  <p className="upload-subtext">Hỗ trợ PDF tối đa 50MB · Xử lý tự động phân loại trang số và trang scan</p>
                  
                  <div className="free-tier-pill-box">
                    <div className="free-feature">
                      <span className="check"></span> Cho phép tối đa <strong>5 trang / lần OCR</strong>
                    </div>
                    <div className="free-feature">
                      <span className="check"></span> Hạn mức <strong>5 lượt chạy / ngày</strong>
                    </div>
                  </div>

                  <input
                    ref={fileInput}
                    type="file"
                    accept=".pdf"
                    style={{ display: 'none' }}
                    onChange={(e) => e.target.files?.[0] && handleUpload(e.target.files[0])}
                  />
                </div>

                {/* Daily Quota Strip */}
                <div className="quota-info-strip">
                  <div className="quota-strip-content">
                    <span className="quota-strip-icon"><svg className="pd-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg></span>
                    <div>
                      <strong>Hạn mức hôm nay:</strong> Còn lại {remainingRuns}/{MAX_DAILY_RUNS} lượt OCR miễn phí.
                      {remainingRuns === 0 && (
                        <span className="quota-alert-red"> (Đã hết lượt, làm mới sau: {resetCountdown})</span>
                      )}
                    </div>
                  </div>
                  <button className="btn-link-upgrade" onClick={() => setShowQuotaModal(true)}>
                    Chi tiết hạn mức →
                  </button>
                </div>
              </div>
            )}

            {/* ── STEP 2: SELECT PAGES ────────────────── */}
            {step === 2 && analysis && (
              <div className="select-step-container">
                {/* Analysis Grid */}
                <div className="analysis-grid">
                  <div className="analysis-card digital">
                    <div className="a-badge">Digital Text</div>
                    <div className="a-value">{analysis.summary?.digital || 0}</div>
                    <div className="a-desc">Trích xuất văn bản gốc cực nhanh</div>
                  </div>
                  <div className="analysis-card scan-simple">
                    <div className="a-badge">Scan Đơn giản</div>
                    <div className="a-value">{analysis.summary?.scan_simple || 0}</div>
                    <div className="a-desc">Tesseract OCR Tiếng Việt & Anh</div>
                  </div>
                  <div className="analysis-card scan-complex">
                    <div className="a-badge">Scan Phức tạp / Chữ viết</div>
                    <div className="a-value">{analysis.summary?.scan_complex || 0}</div>
                    <div className="a-desc">Vision AI tái tạo định dạng & bảng biểu</div>
                  </div>
                </div>

                {/* 5-page notice if file > 5 pages */}
                {analysis.total_pages > MAX_PAGES_PER_JOB && (
                  <div className="notice-banner-free">
                    <span className="notice-icon"></span>
                    <span>
                      Tài liệu có <strong>{analysis.total_pages} trang</strong>. Hệ thống cho phép chọn tối đa <strong>5 trang mỗi lần</strong>. Vui lòng chọn 5 trang cần xử lý.
                    </span>
                  </div>
                )}

                {/* Selection Toolbar */}
                <div className="select-toolbar glass-card">
                  <div className="toolbar-left">
                    <span className="toolbar-label">Chọn nhanh:</span>
                    <button className="btn-chip" onClick={selectFirst5}>5 trang đầu</button>
                    <button className="btn-chip" onClick={selectScanned}>Chỉ scan</button>
                    <button className="btn-chip" onClick={selectAll}>Tất cả (5 trang)</button>
                    <button className="btn-chip" onClick={selectNone}>Bỏ chọn</button>
                    <button className="btn-chip" onClick={selectInvert}>Đảo chọn</button>
                  </div>

                  <div className="toolbar-right">
                    <div className="engine-select-box">
                      <span className="engine-label">Engine OCR:</span>
                      <select 
                        value={forceMethod} 
                        onChange={(e) => setForceMethod(e.target.value)}
                        className="custom-select"
                      >
                        <option value="auto">Auto (Định tuyến thông minh)</option>
                        <option value="tesseract">Tesseract OCR (Nhanh & Tối ưu)</option>
                        <option value="vision">Vision AI (Chính xác cao GPT-5.4)</option>
                      </select>
                    </div>

                    <label className="toggle-label-btn">
                      <input
                        type="checkbox"
                        checked={extractImages}
                        onChange={(e) => setExtractImages(e.target.checked)}
                      />
                      <span>Trích xuất ảnh</span>
                    </label>

                    {/* Selected Count Indicator */}
                    <div className={`selected-count-pill ${selectedPages.size > MAX_PAGES_PER_JOB ? 'over-limit' : ''}`}>
                      <span>Đã chọn: <strong>{selectedPages.size}</strong>/{MAX_PAGES_PER_JOB} trang</span>
                    </div>

                    <button
                      className="btn primary start-ocr-btn"
                      onClick={startOcr}
                      disabled={selectedPages.size === 0 || remainingRuns <= 0}
                    >
                      ▶ Bắt đầu OCR ({selectedPages.size} trang)
                    </button>
                  </div>
                </div>

                {/* Thumbnail Grid */}
                <div className="pages-grid-wrapper">
                  <div className="pages-grid">
                    {analysis.pages.map(page => {
                      const isSelected = selectedPages.has(page.page_num)
                      return (
                        <div
                          key={page.page_num}
                          className={`page-card ${isSelected ? 'selected' : ''}`}
                          onClick={() => togglePage(page.page_num)}
                        >
                          <div className="page-img-container">
                            <img
                              src={getApiUrl(`/api/thumbnail/${job.job_id}/${page.page_num}?width=240`)}
                              alt={`Trang ${page.page_num}`}
                              loading="lazy"
                            />
                            <div className="card-overlay" />
                            <div className="card-check">{isSelected ? '✓' : ''}</div>
                          </div>
                          <div className="card-footer">
                            <span className="card-num">Trang {page.page_num}</span>
                            <span className={`card-badge ${page.classification}`}>
                              {page.classification === 'digital' ? 'DIGITAL' :
                               page.classification === 'scan_simple' ? 'SCAN' : 'AI'}
                            </span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* ── STEP 3: PROCESSING ──────────────────── */}
            {step === 3 && (
              <div className="processing-step-container">
                <div className="progress-card glass-card">
                  <div className="progress-header">
                    <div className="progress-title-block">
                      <div className="progress-icon-ring">
                        {processing ? <span className="spinner spinner-lg" /> : <svg className="pd-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>}
                      </div>
                      <div>
                        <h3>{processing ? 'Đang xử lý OCR...' : 'Đã hoàn tất xử lý!'}</h3>
                        <p className="progress-subtitle">
                          {processing ? 'Hệ thống đang trích xuất từng trang và định dạng nội dung' : 'Đang chuyển sang màn hình kết quả'}
                        </p>
                      </div>
                    </div>
                    <div className="progress-metrics">
                      <span className="metric-pill">⏱ {elapsed}s</span>
                      <span className="metric-pill">{completedCount}/{totalCount} trang</span>
                      <span className="metric-pill percent">{progressPercent}%</span>
                    </div>
                  </div>

                  <div className="progress-bar-track">
                    <div 
                      className={`progress-bar-fill ${processing ? 'active' : ''}`} 
                      style={{ width: `${progressPercent}%` }} 
                    />
                  </div>

                  {summary && (
                    <div className="progress-summary-chips">
                      <span className="chip digital">{summary.methods?.digital || 0} Digital Text</span>
                      <span className="chip tess">{summary.methods?.tesseract || 0} Tesseract OCR</span>
                      <span className="chip vision">{summary.methods?.vision || 0} Vision AI</span>
                      {summary.avg_confidence > 0 && (
                        <span className="chip conf">Độ tin cậy TB: {summary.avg_confidence}%</span>
                      )}
                    </div>
                  )}
                </div>

                {/* Real-time Processing Page Grid */}
                <div className="processing-grid">
                  {[...selectedPages].sort((a, b) => a - b).map(num => {
                    const pr = pageResults[num]
                    const status = pr?.status || 'pending'
                    return (
                      <div key={num} className={`proc-card glass-card ${status}`}>
                        <div className="proc-img-wrapper">
                          <img
                            src={getApiUrl(`/api/thumbnail/${job.job_id}/${num}?width=220`)}
                            alt={`Trang ${num}`}
                            loading="lazy"
                          />
                          <div className="proc-overlay">
                            {status === 'processing' && <span className="spinner spinner-lg" />}
                            {status === 'completed' && <span className="check-done"></span>}
                            {status === 'failed' && <span className="error-mark"></span>}
                          </div>
                        </div>
                        <div className="proc-footer">
                          <span className="proc-num">Trang {num}</span>
                          {pr?.method && pr.method !== 'skipped' && (
                            <span className={`proc-method-badge ${pr.method}`}>{pr.method}</span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* ── STEP 4: RESULTS PREVIEW & EXPORT ────── */}
            {step === 4 && (
              <div className="results-step-container">
                {/* Top Action & Navigation Toolbar */}
                <div className="results-toolbar glass-card">
                  <div className="results-nav-group">
                    <button
                      className="btn-icon"
                      onClick={() => {
                        const idx = resultPages.indexOf(previewPage)
                        if (idx > 0) setPreviewPage(resultPages[idx - 1])
                      }}
                      disabled={resultPages.indexOf(previewPage) <= 0}
                      title="Trang trước"
                    >
                      ◀
                    </button>
                    <span className="page-indicator">
                      Trang <strong>{previewPage || '-'}</strong> / {resultPages.length}
                    </span>
                    <button
                      className="btn-icon"
                      onClick={() => {
                        const idx = resultPages.indexOf(previewPage)
                        if (idx < resultPages.length - 1) setPreviewPage(resultPages[idx + 1])
                      }}
                      disabled={resultPages.indexOf(previewPage) >= resultPages.length - 1}
                      title="Trang sau"
                    >
                      ▶
                    </button>
                  </div>

                  <div className="divider-v" />

                  {/* Current Page Badges */}
                  {currentResult && (
                    <div className="page-meta-tags">
                      {currentResult.method && (
                        <span className={`tag-method ${currentResult.method}`}>
                          {currentResult.method === 'digital' ? 'Digital' :
                           currentResult.method === 'tesseract' ? 'Tesseract OCR' : 'Vision AI'}
                        </span>
                      )}
                      {currentResult.confidence > 0 && (
                        <span className={`tag-confidence ${currentResult.confidence >= 85 ? 'high' : 'medium'}`}>
                          {currentResult.confidence}%
                        </span>
                      )}
                      {currentResult.time_taken > 0 && (
                        <span className="tag-time">⏱ {currentResult.time_taken}s</span>
                      )}
                    </div>
                  )}

                  {/* Search inside result */}
                  <div className="result-search-box">
                    <input
                      type="text"
                      placeholder="Tìm kiếm từ khóa..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                    {searchQuery && <button onClick={() => setSearchQuery('')}>&times;</button>}
                  </div>

                  <div className="toolbar-spacer" />

                  {/* Actions */}
                  <div className="results-actions">
                    {currentResult?.text && (
                      <button className="btn secondary small" onClick={() => copyText(currentResult.text)} title="Sao chép trang này">
                        Copy trang này
                      </button>
                    )}
                    <button 
                      className="btn secondary small"
                      onClick={() => {
                        const allText = resultPages.map(n => {
                          const p = pageResults[n]
                          return p?.text ? `=== Trang ${n} ===\n${p.text}` : ''
                        }).filter(Boolean).join('\n\n')
                        copyText(allText)
                      }}
                      title="Sao chép toàn bộ văn bản"
                    >
                      Copy tất cả ({resultPages.length} trang)
                    </button>

                    {/* Multi-format Downloads */}
                    <button className="btn-export" onClick={() => download('markdown')} title="Tải file Markdown (.md)">
                      Markdown
                    </button>
                    <button className="btn-export" onClick={() => download('docx')} title="Tải file Word (.docx)">
                      Word
                    </button>
                    <button className="btn-export" onClick={() => download('html')} title="Tải file HTML độc lập (.html)">
                      HTML
                    </button>
                    <button className="btn-export" onClick={() => download('txt')} title="Tải file Text (.txt)">
                      TXT
                    </button>
                    <button className="btn-export" onClick={() => download('zip')} title="Tải gói đầy đủ ZIP (ảnh + text)">
                      ZIP
                    </button>

                    {shareUrl && (
                      <button className="btn secondary small" onClick={() => copyText(shareUrl)} title="Sao chép liên kết chia sẻ">
                        Chia sẻ
                      </button>
                    )}

                    {!isSharedView && (
                      <button className="btn ghost small" onClick={() => setStep(2)} title="Chọn lại các trang khác">
                        Chọn lại
                      </button>
                    )}
                  </div>
                </div>

                {/* Main Split-Screen */}
                <div className="results-body">
                  {/* Left Sidebar */}
                  <div className="results-sidebar glass-card">
                    <div className="sidebar-header">Danh sách trang</div>
                    <div className="sidebar-list">
                      {resultPages.map(num => {
                        const pr = pageResults[num]
                        return (
                          <div
                            key={num}
                            className={`result-sidebar-item ${previewPage === num ? 'active' : ''}`}
                            onClick={() => setPreviewPage(num)}
                          >
                            <span className="sidebar-num">{num}</span>
                            <span className="sidebar-label">Trang {num}</span>
                            {pr?.method && (
                              <span className={`sidebar-chip ${pr.method}`}>
                                {pr.method === 'digital' ? 'TXT' : pr.method === 'tesseract' ? 'OCR' : 'AI'}
                              </span>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>

                  {/* Split Screen Panels */}
                  <div className="results-viewer-grid">
                    {/* Left: Original Page Image */}
                    <div className="viewer-panel image-panel glass-card">
                      <div className="panel-header">
                        <h4>Trang gốc {previewPage || '-'}</h4>
                        {previewPage && (
                          <button 
                            className="btn-zoom"
                            onClick={() => setLightboxUrl(getApiUrl(`/api/thumbnail/${job.job_id}/${previewPage}?width=1600`))}
                            title="Phóng to ảnh"
                          >
                            Phóng to
                          </button>
                        )}
                      </div>
                      <div className="panel-content image-scroll">
                        {previewPage && (
                          <img
                            src={getApiUrl(`/api/thumbnail/${job.job_id}/${previewPage}?width=1000`)}
                            alt={`Trang ${previewPage}`}
                            className="preview-doc-image"
                            onClick={() => setLightboxUrl(getApiUrl(`/api/thumbnail/${job.job_id}/${previewPage}?width=1600`))}
                          />
                        )}
                      </div>
                    </div>

                    {/* Right: Extracted OCR Text */}
                    <div className="viewer-panel text-panel glass-card">
                      <div className="panel-header">
                        <div className="view-mode-tabs">
                          <button
                            className={`tab-btn ${viewMode === 'markdown' ? 'active' : ''}`}
                            onClick={() => setViewMode('markdown')}
                          >
                            Markdown (Xem trước)
                          </button>
                          <button
                            className={`tab-btn ${viewMode === 'text' ? 'active' : ''}`}
                            onClick={() => setViewMode('text')}
                          >
                            Văn bản thuần
                          </button>
                          <button
                            className={`tab-btn ${viewMode === 'html' ? 'active' : ''}`}
                            onClick={() => setViewMode('html')}
                          >
                            Bố cục HTML
                          </button>
                          <button
                            className={`tab-btn ${viewMode === 'raw_md' ? 'active' : ''}`}
                            onClick={() => setViewMode('raw_md')}
                          >
                            Raw MD
                          </button>
                          <button
                            className={`tab-btn ${viewMode === 'json' ? 'active' : ''}`}
                            onClick={() => setViewMode('json')}
                          >
                            JSON
                          </button>
                        </div>
                        {currentResult?.text && (
                          <button className="btn-copy-icon" onClick={() => copyText(currentResult.text)} title="Sao chép nội dung"><svg className="pd-icon" viewBox="0 0 24 24" aria-hidden="true"><rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg></button>
                        )}
                      </div>

                      <div className="panel-content text-scroll">
                        {viewMode === 'markdown' && (
                          <div 
                            className="markdown-render-view"
                            dangerouslySetInnerHTML={{ __html: renderedMarkdownHtml || '<p class="empty-text">Không có văn bản</p>' }}
                          />
                        )}

                        {viewMode === 'text' && (
                          <pre className="plain-text-view">{filteredTextContent || 'Không có văn bản'}</pre>
                        )}

                        {viewMode === 'html' && (
                          <div
                            className="layout-html-view"
                            dangerouslySetInnerHTML={{ 
                              __html: DOMPurify.sanitize(currentResult?.html_text || currentResult?.text || '<p>Không có dữ liệu HTML</p>') 
                            }}
                          />
                        )}

                        {viewMode === 'raw_md' && (
                          <pre className="raw-markdown-view">{currentResult?.text || ''}</pre>
                        )}

                        {viewMode === 'json' && (
                          <pre className="json-view">
                            {JSON.stringify(currentResult || {}, null, 2)}
                          </pre>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Bottom Summary Bar */}
                <div className="results-bottom-bar glass-card">
                  <span>Đã xử lý {resultPages.length} trang</span>
                  {summary && (
                    <span>
                      · {summary.methods?.digital || 0} Digital · {summary.methods?.tesseract || 0} Tesseract · {summary.methods?.vision || 0} Vision AI
                    </span>
                  )}
                  {elapsed > 0 && <span>· Thời gian: {elapsed}s</span>}
                  {summary?.avg_confidence > 0 && <span>· Độ tin cậy TB: {summary.avg_confidence}%</span>}
                </div>
              </div>
            )}
          </div>

          {/* ── Lightbox Image Modal ─────────────────── */}
          {lightboxUrl && (
            <div className="lightbox-backdrop" onClick={() => setLightboxUrl(null)}>
              <div className="lightbox-close-btn">&times;</div>
              <div className="lightbox-content-box" onClick={(e) => e.stopPropagation()}>
                <img src={lightboxUrl} alt="Phóng to ảnh" className="lightbox-img" />
              </div>
            </div>
          )}

          {/* ── Quota Information Modal ───────────────── */}
          {showQuotaModal && (
            <div className="modal-backdrop" onClick={() => setShowQuotaModal(false)}>
              <div className="modal-card glass-card" onClick={(e) => e.stopPropagation()}>
                <div className="modal-header">
                  <h3>Hạn Mức Sử Dụng OCR</h3>
                  <button className="modal-close" onClick={() => setShowQuotaModal(false)}>&times;</button>
                </div>
                <div className="modal-body">
                  <div className="quota-single-card">
                    <h4>Quy định Hạn mức</h4>
                    <ul className="tier-features">
                      <li>Tối đa <strong>5 trang</strong> cho mỗi lần chạy OCR</li>
                      <li>Tối đa <strong>5 lượt chạy</strong> mỗi ngày</li>
                      <li>Tự động nhận diện Digital Text, Tesseract OCR và Vision AI</li>
                      <li>Tải xuống đầy đủ định dạng: Markdown (.md), Word (.docx), TXT, HTML & ZIP</li>
                    </ul>
                    <div className="tier-usage-box" style={{ marginTop: 16 }}>
                      <div>Hôm nay đã dùng: <strong>{quota.used}/5</strong> lượt</div>
                      <div>Còn lại: <strong className={remainingRuns === 0 ? 'text-red' : 'text-green'}>{remainingRuns}</strong> lượt</div>
                      <div className="reset-timer" style={{ marginTop: 4 }}>Làm mới sau: <code>{resetCountdown}</code></div>
                    </div>
                  </div>

                  {/* Quota Usage History Today */}
                  {quota.history && quota.history.length > 0 && (
                    <div className="quota-history-section">
                      <h5>Lịch sử chạy hôm nay:</h5>
                      <div className="quota-history-list">
                        {quota.history.map((h, i) => (
                          <div key={i} className="quota-history-item">
                            <span className="q-file">{h.filename}</span>
                            <span className="q-pages">{h.pages} trang</span>
                            <span className="q-time">{new Date(h.timestamp).toLocaleTimeString('vi-VN')}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

        </>
        )}

          {/* ── Settings Modal ───────────────────────── */}
          {showSettingsModal && (
            <div className="modal-backdrop" onClick={() => setShowSettingsModal(false)}>
              <div className="modal-card glass-card" onClick={(e) => e.stopPropagation()}>
                <div className="modal-header">
                  <h3>Cài Đặt Kết Nối Máy Chủ</h3>
                  <button className="modal-close" onClick={() => setShowSettingsModal(false)}>&times;</button>
                </div>
                <div className="modal-body">
                  <div className="form-group">
                    <label>Địa chỉ Backend Server</label>
                    <input
                      type="text"
                      value={customBackendInput}
                      onChange={(e) => setCustomBackendInput(e.target.value)}
                      placeholder="https://smartpdf.phongdang.io.vn"
                    />
                    <small className="form-hint">
                      Mặc định dùng địa chỉ ứng dụng: <code>{DEFAULT_BACKEND_URL}</code>
                    </small>
                  </div>

                  <div className="server-test-box">
                    <div className="test-row">
                      <span>Trạng thái kết nối:</span>
                      <span className={`status-text ${backendHealth.status}`}>
                        {backendHealth.status === 'online' ? `Online (${backendHealth.ping}ms)` : 'Offline / Lỗi'}
                      </span>
                    </div>
                    <button className="btn secondary small" onClick={checkHealth}>
                      Kiểm tra kết nối lại
                    </button>
                  </div>

                  <div className="modal-footer-actions">
                    <button className="btn ghost" onClick={() => setCustomBackendInput(DEFAULT_BACKEND_URL)}>
                      Mặc định
                    </button>
                    <button className="btn primary" onClick={handleSaveSettings}>
                      Lưu cài đặt
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
      </main>

      <footer className="pd-footer">
        <p className="pd-eco-line">Hệ sinh thái của ThS. Đặng Quốc Phong: <a href="https://phongdang.io.vn" target="_blank" rel="noopener noreferrer">phongdang.io.vn</a> · ClassTools.vn</p>
      </footer>
    </div>
  )
}
