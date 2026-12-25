import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  FolderArchive,
  Info,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  XCircle,
} from 'lucide-react'
import PageHeader from '../../admin/components/PageHeader'
import { useAdminStore } from '../../context/useAdminStore'
import { useAuth } from '../../context/useAuth'
import {
  discoverFirestoreCollections,
  exportCollectionsToZip,
  exportSingleCollection,
  triggerBrowserDownload,
} from '../../services/firestoreExportService'

function formatTimeShort(iso) {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return '—'
  }
}

function CollectionStatusBadge({ status, accessible, error }) {
  if (status === 'exporting') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-semibold text-brand-700 ring-1 ring-inset ring-brand-100">
        <Loader2 className="h-3 w-3 animate-spin" />
        Exporting
      </span>
    )
  }
  if (status === 'success') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-100">
        <CheckCircle2 className="h-3 w-3" />
        Exported
      </span>
    )
  }
  if (status === 'error' || accessible === false || error) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-700 ring-1 ring-inset ring-red-100">
        <XCircle className="h-3 w-3" />
        Failed
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600 ring-1 ring-inset ring-slate-200">
      Ready
    </span>
  )
}

function KpiCard({ title, value, subtitle, icon: Icon, iconWrapClass }) {
  return (
    <div className="rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">
      <div
        className={`flex h-10 w-10 items-center justify-center rounded-xl ${
          iconWrapClass || 'bg-brand-50 text-brand-600'
        }`}
      >
        <Icon className="h-5 w-5" />
      </div>
      <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-muted">
        {title}
      </p>
      <p className="mt-1 truncate text-xl font-extrabold text-ink sm:text-2xl">
        {value}
      </p>
      {subtitle && <p className="mt-1 truncate text-xs text-muted">{subtitle}</p>}
    </div>
  )
}

export default function DatabaseExportPage() {
  const { isAuthenticated, isAdmin, user } = useAuth()
  const { pushToast } = useAdminStore()

  const [discoveryMode, setDiscoveryMode] = useState(null) // 'admin-sdk' | 'client-sdk' | null
  const [backendMessage, setBackendMessage] = useState(null)
  const [collections, setCollections] = useState([])
  const [emptySkippedCount, setEmptySkippedCount] = useState(0)
  const [includeEmpty, setIncludeEmpty] = useState(false)
  const [customPathInput, setCustomPathInput] = useState('')
  const [customPaths, setCustomPaths] = useState([])
  const [scanError, setScanError] = useState(null)
  const [scanning, setScanning] = useState(true)

  const [exportStatus, setExportStatus] = useState('idle')
  // 'idle' | 'exporting' | 'complete' | 'partial' | 'failed' | 'cancelled'
  const [progress, setProgress] = useState({
    currentCollection: '',
    completedCollections: 0,
    totalCollections: 0,
    exportedDocuments: 0,
    percent: 0,
  })
  const [lastExport, setLastExport] = useState(null)
  const [activeSingleKey, setActiveSingleKey] = useState(null)

  const abortControllerRef = useRef(null)
  const exportsCacheRef = useRef(new Map())
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortControllerRef.current?.abort()
    }
  }, [])

  const applyDiscoveryResult = useCallback((result) => {
    if (!mountedRef.current) return
    setDiscoveryMode(result.mode)
    setBackendMessage(result.backendMessage)
    setCollections(result.collections)
    setEmptySkippedCount(result.emptySkippedCount || 0)
    setScanError(null)
    setScanning(false)
  }, [])

  const scanCollections = useCallback(
    async ({ paths = customPaths, showEmpty = includeEmpty } = {}) => {
      setScanning(true)
      setScanError(null)
      try {
        const result = await discoverFirestoreCollections({
          customPaths: paths,
          includeEmptySchemaCollections: showEmpty,
        })
        applyDiscoveryResult(result)
      } catch (err) {
        if (!mountedRef.current) return
        setScanError(err?.message || 'Failed to detect Firestore collections.')
        setScanning(false)
      }
    },
    [applyDiscoveryResult, customPaths, includeEmpty],
  )

  useEffect(() => {
    if (!isAuthenticated || !isAdmin) return undefined
    let cancelled = false
    const controller = new AbortController()

    discoverFirestoreCollections({
      customPaths: [],
      includeEmptySchemaCollections: false,
      signal: controller.signal,
    })
      .then((result) => {
        if (cancelled) return
        applyDiscoveryResult(result)
      })
      .catch((err) => {
        if (cancelled || err?.name === 'AbortError') return
        setScanError(err?.message || 'Failed to detect Firestore collections.')
        setScanning(false)
      })

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [isAuthenticated, isAdmin, applyDiscoveryResult])

  const stats = useMemo(() => {
    let topLevel = 0
    let subcollections = 0
    let totalDocs = 0
    let errorCount = 0
    let unknownCount = 0

    for (const c of collections) {
      if (c.type === 'subcollection') subcollections += 1
      else topLevel += 1

      if (typeof c.documentCount === 'number') {
        totalDocs += c.documentCount
      } else {
        unknownCount += 1
      }

      if (c.status === 'error' || c.accessible === false) {
        errorCount += 1
      }
    }

    return {
      total: collections.length,
      topLevel,
      subcollections,
      totalDocs,
      errorCount,
      unknownCount,
    }
  }, [collections])

  const isBusyExporting = exportStatus === 'exporting' || Boolean(activeSingleKey)

  const handleToggleIncludeEmpty = async (checked) => {
    setIncludeEmpty(checked)
    await scanCollections({ paths: customPaths, showEmpty: checked })
  }

  const handleAddCustomPath = async (e) => {
    e.preventDefault()
    const cleaned = customPathInput.trim().replace(/^\/+|\/+$/g, '')
    if (!cleaned) return
    const nextPaths = customPaths.includes(cleaned)
      ? customPaths
      : [...customPaths, cleaned]
    setCustomPaths(nextPaths)
    setCustomPathInput('')
    await scanCollections({ paths: nextPaths, showEmpty: includeEmpty })
  }

  const handleRemoveCustomPath = async (target) => {
    const nextPaths = customPaths.filter((p) => p !== target)
    setCustomPaths(nextPaths)
    await scanCollections({ paths: nextPaths, showEmpty: includeEmpty })
  }

  const handleCancelExport = () => {
    abortControllerRef.current?.abort()
  }

  const runZipExport = useCallback(
    async ({ targets, reuseCache = false, label = 'Full Backup' }) => {
      if (!targets.length || isBusyExporting || scanning) return

      const controller = new AbortController()
      abortControllerRef.current = controller

      if (!reuseCache) {
        exportsCacheRef.current = new Map()
      }

      setExportStatus('exporting')
      setProgress({
        currentCollection: targets[0]?.displayPath || targets[0]?.path || '',
        completedCollections: 0,
        totalCollections: targets.length,
        exportedDocuments: 0,
        percent: 0,
      })

      try {
        const result = await exportCollectionsToZip(targets, {
          mode: discoveryMode || 'client-sdk',
          existingExportsMap: reuseCache
            ? new Map(exportsCacheRef.current)
            : new Map(),
          signal: controller.signal,
          onCollectionUpdate: (key, patch) => {
            if (!mountedRef.current) return
            setCollections((prev) =>
              prev.map((col) => (col.key === key ? { ...col, ...patch } : col)),
            )
          },
          onOverallProgress: (nextProgress) => {
            if (!mountedRef.current) return
            setProgress(nextProgress)
          },
          onDynamicCollectionAdded: (newEntry) => {
            if (!mountedRef.current) return
            setCollections((prev) => {
              if (prev.some((c) => c.key === newEntry.key)) return prev
              return [...prev, newEntry]
            })
          },
        })

        if (!mountedRef.current) return
        exportsCacheRef.current = result.exportsMap

        let downloaded = false
        if (result.zipBytes && result.succeededCollections > 0) {
          const blob = new Blob([result.zipBytes], { type: 'application/zip' })
          triggerBrowserDownload(blob, result.zipFilename)
          downloaded = true
        }

        const nextStatus = result.isComplete
          ? 'complete'
          : result.succeededCollections > 0
            ? 'partial'
            : 'failed'

        setExportStatus(nextStatus)
        setLastExport({
          at: new Date().toISOString(),
          label,
          fileName: downloaded ? result.zipFilename : null,
          totalCollections: result.totalCollections,
          succeededCollections: result.succeededCollections,
          failedCollections: result.failedCollections,
          exportedDocuments: result.exportedDocuments,
          failedDocuments: result.failedDocuments,
          unknownFailedCollectionsCount: result.unknownFailedCollectionsCount,
          isComplete: result.isComplete,
          status: nextStatus,
        })

        if (result.isComplete) {
          pushToast(
            `Exported ${result.exportedDocuments.toLocaleString('en-IN')} documents across ${result.succeededCollections} collections.`,
            'success',
          )
        } else if (result.succeededCollections > 0) {
          pushToast(
            `Incomplete backup: ${result.failedCollections.length} collection(s) failed.`,
            'warning',
          )
        } else {
          pushToast('Export failed. No collections could be exported.', 'error')
        }
      } catch (err) {
        if (!mountedRef.current) return
        if (err?.name === 'AbortError') {
          setExportStatus('cancelled')
          pushToast('Database export cancelled.', 'info')
        } else {
          setExportStatus('failed')
          pushToast(err?.message || 'Database export failed.', 'error')
        }
      } finally {
        abortControllerRef.current = null
      }
    },
    [discoveryMode, isBusyExporting, pushToast, scanning],
  )

  const handleExportAll = () => {
    runZipExport({
      targets: collections,
      reuseCache: false,
      label: 'Full Database Backup (ZIP)',
    })
  }

  const handleRetryFailed = () => {
    const failedKeys = new Set(
      (lastExport?.failedCollections || []).map((f) => f.key),
    )
    const targets = collections.filter(
      (c) => failedKeys.has(c.key) || c.status === 'error',
    )
    if (!targets.length) return
    runZipExport({
      targets,
      reuseCache: true,
      label: 'Retry Failed Collections (ZIP)',
    })
  }

  const handleExportSingle = async (colEntry) => {
    if (!colEntry || isBusyExporting || scanning) return
    setActiveSingleKey(colEntry.key)
    setCollections((prev) =>
      prev.map((c) =>
        c.key === colEntry.key ? { ...c, status: 'exporting', error: null } : c,
      ),
    )

    try {
      const result = await exportSingleCollection(colEntry, {
        mode: discoveryMode || 'client-sdk',
        onProgress: ({ exportedDocs }) => {
          if (!mountedRef.current) return
          setCollections((prev) =>
            prev.map((c) =>
              c.key === colEntry.key
                ? { ...c, exportedCount: exportedDocs }
                : c,
            ),
          )
        },
        onSubcollectionsDiscovered: (subItems) => {
          if (!mountedRef.current || !subItems?.length) return
          // Re-surface newly discovered nested subcollections in the list
          setCollections((prev) => {
            const next = [...prev]
            for (const sub of subItems) {
              const existingIdx = next.findIndex((c) => c.key === sub.hierarchyKey)
              if (existingIdx >= 0) {
                const existing = next[existingIdx]
                if (!existing.concretePaths?.includes(sub.concretePath)) {
                  next[existingIdx] = {
                    ...existing,
                    concretePaths: [...(existing.concretePaths || []), sub.concretePath],
                  }
                }
              }
            }
            return next
          })
        },
      })

      if (!mountedRef.current) return
      exportsCacheRef.current.set(colEntry.key, {
        ...result,
        displayPath: colEntry.displayPath || colEntry.path,
      })

      const blob = new Blob([result.csv], {
        type: 'text/csv;charset=utf-8;',
      })
      triggerBrowserDownload(blob, result.fileName)

      setCollections((prev) =>
        prev.map((c) =>
          c.key === colEntry.key
            ? {
                ...c,
                status: 'success',
                accessible: true,
                error: null,
                exportedCount: result.rowCount,
                columnCount: result.columnCount,
                duplicatesSkipped: result.duplicatesSkipped,
              }
            : c,
        ),
      )

      setLastExport({
        at: new Date().toISOString(),
        label: `Single CSV: ${colEntry.displayPath}`,
        fileName: result.fileName,
        totalCollections: 1,
        succeededCollections: 1,
        failedCollections: [],
        exportedDocuments: result.rowCount,
        failedDocuments: 0,
        unknownFailedCollectionsCount: 0,
        isComplete: true,
        status: 'complete',
      })

      pushToast(
        `Downloaded ${result.fileName} (${result.rowCount.toLocaleString('en-IN')} docs).`,
        'success',
      )
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err?.message || 'Failed to export collection.'
      setCollections((prev) =>
        prev.map((c) =>
          c.key === colEntry.key ? { ...c, status: 'error', error: msg } : c,
        ),
      )
      pushToast(`Failed to export ${colEntry.displayPath}: ${msg}`, 'error')
    } finally {
      if (mountedRef.current) setActiveSingleKey(null)
    }
  }

  // Defense-in-depth guard (AdminLayout also protects /admin/*)
  if (!isAuthenticated || !isAdmin) {
    return (
      <div className="rounded-2xl border border-danger/30 bg-red-50 p-6 text-sm text-danger">
        <p className="font-bold">Admin access required</p>
        <p className="mt-1">
          Only authenticated store administrators can access the Database Export
          utility.
        </p>
      </div>
    )
  }

  const exportStatusDisplay = (() => {
    if (scanning) {
      return {
        label: 'Scanning…',
        sub: 'Detecting collections',
        icon: Loader2,
        wrap: 'bg-brand-50 text-brand-600',
      }
    }
    switch (exportStatus) {
      case 'exporting':
        return {
          label: 'Exporting…',
          sub: `${progress.percent}% complete`,
          icon: Loader2,
          wrap: 'bg-brand-50 text-brand-600',
        }
      case 'complete':
        return {
          label: 'Backup Complete',
          sub: 'All collections exported',
          icon: CheckCircle2,
          wrap: 'bg-emerald-50 text-emerald-600',
        }
      case 'partial':
        return {
          label: 'Incomplete',
          sub: `${lastExport?.failedCollections?.length || 0} failed`,
          icon: AlertTriangle,
          wrap: 'bg-amber-50 text-amber-600',
        }
      case 'failed':
        return {
          label: 'Failed',
          sub: 'Retry required',
          icon: XCircle,
          wrap: 'bg-red-50 text-red-600',
        }
      case 'cancelled':
        return {
          label: 'Cancelled',
          sub: 'Stopped by admin',
          icon: Square,
          wrap: 'bg-slate-100 text-slate-600',
        }
      default:
        return {
          label: 'Ready',
          sub: 'Read-only export',
          icon: ShieldCheck,
          wrap: 'bg-emerald-50 text-emerald-600',
        }
    }
  })()

  return (
    <div className="animate-fade-up space-y-6">
      <PageHeader
        title="Database Export"
        subtitle="Read-only Firestore backup utility — export every collection separately as UTF-8 CSV files for migration."
        breadcrumbs={['Admin', 'Store', 'Database Export']}
        actions={
          <>
            <button
              type="button"
              onClick={() => scanCollections()}
              disabled={scanning || isBusyExporting}
              className="inline-flex items-center gap-2 rounded-xl border border-line bg-white px-4 py-2.5 text-sm font-semibold text-ink-soft transition hover:bg-surface disabled:opacity-60"
            >
              <RefreshCw
                className={`h-4 w-4 ${scanning ? 'animate-spin' : ''}`}
              />
              Refresh
            </button>
            {exportStatus === 'exporting' ? (
              <button
                type="button"
                onClick={handleCancelExport}
                className="inline-flex items-center gap-2 rounded-xl bg-danger px-4 py-2.5 text-sm font-bold text-white transition hover:bg-red-600"
              >
                <Square className="h-4 w-4" />
                Cancel Export
              </button>
            ) : (
              <button
                type="button"
                onClick={handleExportAll}
                disabled={
                  scanning || isBusyExporting || collections.length === 0
                }
                className="inline-flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-bold text-white shadow-soft transition hover:bg-brand-600 disabled:opacity-60"
              >
                <FolderArchive className="h-4 w-4" />
                Export All Collections (CSV)
              </button>
            )}
          </>
        }
      />

      {/* KPI summary cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          title="Total Collections Detected"
          value={scanning ? '…' : stats.total}
          subtitle={
            scanning
              ? 'Checking Firestore…'
              : `${stats.topLevel} top-level · ${stats.subcollections} subcollection${stats.subcollections === 1 ? '' : 's'}`
          }
          icon={Layers}
        />
        <KpiCard
          title="Total Documents"
          value={scanning ? '…' : stats.totalDocs.toLocaleString('en-IN')}
          subtitle={
            stats.unknownCount > 0
              ? `${stats.unknownCount} collection(s) count unavailable`
              : 'Across accessible collections'
          }
          icon={Database}
        />
        <KpiCard
          title="Export Status"
          value={exportStatusDisplay.label}
          subtitle={exportStatusDisplay.sub}
          icon={exportStatusDisplay.icon}
          iconWrapClass={exportStatusDisplay.wrap}
        />
        <KpiCard
          title="Last Session Export"
          value={
            lastExport
              ? `${lastExport.exportedDocuments.toLocaleString('en-IN')} docs`
              : 'Not run yet'
          }
          subtitle={
            lastExport
              ? `${lastExport.isComplete ? 'Complete' : 'Incomplete'} · ${formatTimeShort(lastExport.at)}`
              : `Signed in: ${user?.email || 'Admin'}`
          }
          icon={FileSpreadsheet}
        />
      </div>

      {/* Discovery mode info & custom collection probe */}
      <section className="rounded-2xl border border-line bg-white p-4 shadow-card sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex items-start gap-3">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                discoveryMode === 'admin-sdk'
                  ? 'bg-emerald-50 text-emerald-600'
                  : 'bg-brand-50 text-brand-600'
              }`}
            >
              {discoveryMode === 'admin-sdk' ? (
                <ShieldCheck className="h-5 w-5" />
              ) : (
                <Info className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-ink">
                  {discoveryMode === 'admin-sdk'
                    ? 'Trusted Backend Admin SDK Mode'
                    : discoveryMode === 'client-sdk'
                      ? 'Authenticated Client SDK Mode'
                      : 'Detecting Enumeration Mode…'}
                </h2>
                <span className="rounded-full bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-ink-soft ring-1 ring-inset ring-line">
                  Read-only
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                {discoveryMode === 'admin-sdk'
                  ? 'Full dynamic root collection and recursive nested subcollection discovery is active via the authenticated server Admin SDK endpoint.'
                  : 'Probing all 24 collections declared in firestore.rules using your authenticated admin session without weakening security rules. Because the browser Firestore SDK cannot list unlisted root/subcollection names, configure FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY on the server API for automatic enumeration of unlisted or nested subcollections.'}
              </p>
              {discoveryMode === 'client-sdk' && backendMessage && (
                <p className="mt-1 text-[11px] text-amber-700">
                  {backendMessage}
                </p>
              )}
            </div>
          </div>

          {discoveryMode === 'client-sdk' && (
            <label className="flex shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-line bg-surface/60 px-3 py-2 text-xs font-semibold text-ink-soft">
              <input
                type="checkbox"
                checked={includeEmpty}
                disabled={scanning || isBusyExporting}
                onChange={(e) => handleToggleIncludeEmpty(e.target.checked)}
                className="h-4 w-4 rounded border-line text-brand-500 focus:ring-brand-400"
              />
              <span>
                Include empty schema collections (0 docs)
                {!includeEmpty && emptySkippedCount > 0
                  ? ` · ${emptySkippedCount} hidden`
                  : ''}
              </span>
            </label>
          )}
        </div>

        {/* Custom collection / subcollection template probe */}
        <form
          onSubmit={handleAddCustomPath}
          className="mt-4 flex flex-col gap-2 border-t border-line pt-4 sm:flex-row sm:items-center"
        >
          <input
            type="text"
            value={customPathInput}
            onChange={(e) => setCustomPathInput(e.target.value)}
            placeholder="Probe extra path or subcollection (e.g. orders/{doc}/events or legacyData)"
            className="w-full rounded-xl border border-line bg-white px-3 py-2 text-sm outline-none transition focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
          />
          <button
            type="submit"
            disabled={scanning || isBusyExporting || !customPathInput.trim()}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-line bg-surface px-4 py-2 text-sm font-semibold text-ink transition hover:bg-brand-50 hover:text-brand-700 disabled:opacity-60"
          >
            <Plus className="h-4 w-4" />
            Probe Path
          </button>
        </form>

        {customPaths.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {customPaths.map((p) => (
              <span
                key={p}
                className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700 ring-1 ring-inset ring-brand-100"
              >
                {p}
                <button
                  type="button"
                  onClick={() => handleRemoveCustomPath(p)}
                  disabled={scanning || isBusyExporting}
                  className="text-brand-500 hover:text-brand-800 disabled:opacity-50"
                  aria-label={`Remove ${p}`}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
      </section>

      {/* Scan error alert */}
      {scanError && (
        <div className="flex items-start gap-3 rounded-2xl border border-danger/30 bg-red-50 px-4 py-3 text-sm text-danger">
          <XCircle className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <p className="font-bold">Collection detection error</p>
            <p className="mt-0.5">{scanError}</p>
          </div>
        </div>
      )}

      {/* Live export progress bar */}
      {exportStatus === 'exporting' && (
        <section className="rounded-2xl border border-brand-200 bg-brand-50/60 p-4 shadow-card sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-ink">
              <Loader2 className="h-4 w-4 animate-spin text-brand-600" />
              <span>
                Exporting {progress.currentCollection || 'collections'}…
              </span>
            </div>
            <span className="text-xs font-bold text-brand-700">
              {progress.percent}% · {progress.completedCollections} /{' '}
              {progress.totalCollections} collections ·{' '}
              {progress.exportedDocuments.toLocaleString('en-IN')} docs
            </span>
          </div>
          <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white ring-1 ring-brand-100">
            <div
              className="h-full rounded-full bg-brand-500 transition-all duration-300"
              style={{ width: `${Math.min(Math.max(progress.percent, 2), 100)}%` }}
            />
          </div>
        </section>
      )}

      {/* Last export session report banner */}
      {lastExport && exportStatus !== 'exporting' && (
        <section
          className={`rounded-2xl border p-4 shadow-card sm:p-5 ${
            lastExport.isComplete
              ? 'border-emerald-200 bg-emerald-50/70'
              : 'border-amber-300 bg-amber-50/80'
          }`}
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-3">
              {lastExport.isComplete ? (
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
              ) : (
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              )}
              <div className="min-w-0">
                <p
                  className={`text-sm font-bold ${
                    lastExport.isComplete ? 'text-emerald-900' : 'text-amber-900'
                  }`}
                >
                  {lastExport.isComplete
                    ? 'Complete Read-Only Backup Verified'
                    : `Backup Incomplete — ${lastExport.failedCollections.length} collection(s) failed`}
                </p>
                <p className="mt-1 text-xs text-ink-soft">
                  {lastExport.label} · {formatTimeShort(lastExport.at)}
                  {lastExport.fileName ? ` · ${lastExport.fileName}` : ''}
                </p>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-ink">
                  <span>
                    Collections Exported: {lastExport.succeededCollections} /{' '}
                    {lastExport.totalCollections}
                  </span>
                  <span>
                    Documents Exported:{' '}
                    {lastExport.exportedDocuments.toLocaleString('en-IN')}
                  </span>
                  <span>
                    Failed Collections: {lastExport.failedCollections.length}
                  </span>
                  <span>
                    Failed Documents:{' '}
                    {lastExport.failedDocuments.toLocaleString('en-IN')}
                    {lastExport.unknownFailedCollectionsCount > 0
                      ? ` (+ ${lastExport.unknownFailedCollectionsCount} unknown)`
                      : ''}
                  </span>
                </div>
                {!lastExport.isComplete &&
                  lastExport.failedCollections.length > 0 && (
                    <div className="mt-3 rounded-xl border border-amber-200 bg-white/80 p-3 text-xs">
                      <p className="font-bold text-amber-900">
                        Do not treat this backup as complete until these
                        collections succeed:
                      </p>
                      <ul className="mt-1.5 space-y-1 text-red-700">
                        {lastExport.failedCollections.map((f) => (
                          <li key={f.key}>
                            <span className="font-semibold">
                              {f.displayPath}
                            </span>
                            : {f.error}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
              </div>
            </div>

            {lastExport.failedCollections.length > 0 && (
              <button
                type="button"
                onClick={handleRetryFailed}
                disabled={isBusyExporting || scanning}
                className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-amber-600 px-4 py-2 text-sm font-bold text-white transition hover:bg-amber-700 disabled:opacity-60"
              >
                <RotateCcw className="h-4 w-4" />
                Retry Failed Collections
              </button>
            )}
          </div>
        </section>
      )}

      {/* Detected collections list */}
      <section className="rounded-2xl border border-line bg-white p-4 shadow-card sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-ink">
              Detected Collections
            </h2>
            <p className="text-sm text-muted">
              Every CSV preserves <code>document_id</code>, all fields, ISO 8601
              timestamps, and nested JSON values in UTF-8 encoding.
            </p>
          </div>
          {stats.errorCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-3 py-1 text-xs font-semibold text-red-700 ring-1 ring-inset ring-red-100">
              <AlertTriangle className="h-3.5 w-3.5" />
              {stats.errorCount} inaccessible / error
            </span>
          )}
        </div>

        {scanning ? (
          <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <Loader2 className="h-7 w-7 animate-spin text-brand-500" />
            <p className="text-sm font-medium text-muted">
              Detecting Firestore collections and document counts…
            </p>
          </div>
        ) : collections.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted">
            No accessible non-empty collections detected. Click Refresh or probe
            a custom path above.
          </p>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden overflow-x-auto rounded-xl border border-line md:block">
              <table className="w-full min-w-[740px] text-left text-sm">
                <thead className="bg-surface text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="px-4 py-3 font-semibold">
                      Collection / Path
                    </th>
                    <th className="px-4 py-3 font-semibold">CSV File</th>
                    <th className="px-4 py-3 font-semibold">Documents</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 text-right font-semibold">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {collections.map((col) => {
                    const isFailed =
                      col.status === 'error' || col.accessible === false
                    const isRowExporting =
                      col.status === 'exporting' ||
                      activeSingleKey === col.key
                    return (
                      <tr
                        key={col.key}
                        className="border-t border-line align-top hover:bg-surface/60"
                      >
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-ink">
                              {col.displayPath || col.path}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${
                                col.type === 'subcollection'
                                  ? 'bg-violet-50 text-violet-700 ring-violet-100'
                                  : 'bg-brand-50 text-brand-700 ring-brand-100'
                              }`}
                            >
                              {col.type === 'subcollection'
                                ? 'Subcollection'
                                : 'Top-level'}
                            </span>
                          </div>
                          {col.error && (
                            <p className="mt-1 text-xs text-red-700">
                              {col.error}
                            </p>
                          )}
                          {col.partialSubcollectionScan && (
                            <p className="mt-1 text-[11px] text-muted">
                              Additional subcollections are checked during full
                              export pagination.
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-ink-soft">
                          database-backup/{col.fileName}
                        </td>
                        <td className="px-4 py-3 font-semibold text-ink">
                          {typeof col.documentCount === 'number'
                            ? col.documentCount.toLocaleString('en-IN')
                            : '—'}
                          {typeof col.exportedCount === 'number' &&
                            col.status === 'exporting' && (
                              <span className="ml-1.5 text-xs font-normal text-muted">
                                ({col.exportedCount.toLocaleString('en-IN')}{' '}
                                read)
                              </span>
                            )}
                          {typeof col.exportedCount === 'number' &&
                            col.status === 'success' && (
                              <span className="ml-1.5 text-xs font-normal text-emerald-700">
                                ({col.exportedCount.toLocaleString('en-IN')}{' '}
                                exported)
                              </span>
                            )}
                        </td>
                        <td className="px-4 py-3">
                          <CollectionStatusBadge
                            status={col.status}
                            accessible={col.accessible}
                            error={col.error}
                          />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleExportSingle(col)}
                            disabled={isBusyExporting || scanning}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700 disabled:opacity-50"
                          >
                            {isRowExporting ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : isFailed ? (
                              <RotateCcw className="h-3.5 w-3.5" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            {isFailed ? 'Retry' : 'Export CSV'}
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile card layout */}
            <div className="space-y-3 md:hidden">
              {collections.map((col) => {
                const isFailed =
                  col.status === 'error' || col.accessible === false
                const isRowExporting =
                  col.status === 'exporting' || activeSingleKey === col.key
                return (
                  <article
                    key={col.key}
                    className="rounded-xl border border-line p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-bold text-ink">
                          {col.displayPath || col.path}
                        </p>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-muted">
                          database-backup/{col.fileName}
                        </p>
                      </div>
                      <CollectionStatusBadge
                        status={col.status}
                        accessible={col.accessible}
                        error={col.error}
                      />
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-2 text-xs">
                      <span className="text-muted">
                        Documents:{' '}
                        <strong className="text-ink">
                          {typeof col.documentCount === 'number'
                            ? col.documentCount.toLocaleString('en-IN')
                            : '—'}
                        </strong>
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${
                          col.type === 'subcollection'
                            ? 'bg-violet-50 text-violet-700 ring-violet-100'
                            : 'bg-brand-50 text-brand-700 ring-brand-100'
                        }`}
                      >
                        {col.type === 'subcollection'
                          ? 'Subcollection'
                          : 'Top-level'}
                      </span>
                    </div>
                    {col.error && (
                      <p className="mt-2 text-xs text-red-700">{col.error}</p>
                    )}
                    <button
                      type="button"
                      onClick={() => handleExportSingle(col)}
                      disabled={isBusyExporting || scanning}
                      className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-3 py-2 text-xs font-semibold text-ink transition hover:bg-brand-50 hover:text-brand-700 disabled:opacity-50"
                    >
                      {isRowExporting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : isFailed ? (
                        <RotateCcw className="h-3.5 w-3.5" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      {isFailed ? 'Retry Export' : 'Export CSV'}
                    </button>
                  </article>
                )
              })}
            </div>
          </>
        )}
      </section>
    </div>
  )
}
