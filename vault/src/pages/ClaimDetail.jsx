import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useParams, Link } from "react-router-dom";
import { fetchClaim, updateClaim } from "../lib/api/claims.js";
import { fetchClaimItems, updateClaimItem, deleteClaimItem, addClaimItem } from "../lib/api/claimItems.js";
import {
  fetchReviewFiles,
  uploadReviewFile,
  uploadPhotoLogEntry,
  deleteReviewFile,
  getReviewFileSignedUrl,
  validateReviewFile,
  maxReviewFilesForPlan,
} from "../lib/api/reviewFiles.js";
import { runAnalysis, pollRun, fetchFindings, updateFindingStatus } from "../lib/api/analysis.js";
import { fetchVoiceNotes, createVoiceNote, updateVoiceNote, deleteVoiceNote } from "../lib/api/voiceNotes.js";
import { createLetterRecord } from "../lib/api/letters.js";
import { generateReviewSummaryPdf } from "../lib/reviewSummary/pdf.js";
import { logEvent } from "../lib/api/analyticsEvents.js";
import { fetchPhotosForClaimItems } from "../lib/api/claimItemPhotos.js";
import { useAuth } from "../lib/AuthContext.jsx";
import Card from "../components/ui/Card.jsx";
import PhotoEvidence from "../components/claims/PhotoEvidence.jsx";
import Button from "../components/ui/Button.jsx";
import { Field, Input, Select, Textarea } from "../components/ui/Field.jsx";
import { formatCurrency, formatRange, formatBytes, formatDate, formatDateTime, midpoint } from "../lib/format.js";
import { categoryLabel } from "../lib/categories.js";
import { LOSS_TYPES } from "../lib/lossTypes.js";
import { TRADES } from "../lib/trades.js";
import { lineTotal, claimTotal } from "../lib/claimMath.js";
import { ANALYSIS_DISCLAIMER } from "../lib/disclaimer.js";
import { SUPPORTED_STATES, stateName } from "../lib/states.js";

const STATUS_OPTIONS = [
  { value: "new", label: "New" },
  { value: "under_review", label: "Under Review" },
  { value: "findings_reviewed", label: "Findings Reviewed" },
  { value: "documentation_complete", label: "Documentation Complete" },
  { value: "completed", label: "Completed" },
];

function groupPhotosByItemId(photos) {
  const grouped = {};
  for (const photo of photos) {
    (grouped[photo.claim_item_id] ??= []).push(photo);
  }
  return grouped;
}

export default function ClaimDetail() {
  const { id } = useParams();
  const { user, profile } = useAuth();
  const [claim, setClaim] = useState(null);
  const [rows, setRows] = useState([]);
  const [photosByItemId, setPhotosByItemId] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editingInfo, setEditingInfo] = useState(false);
  const [exportingSummary, setExportingSummary] = useState(false);
  const [summaryExportedOk, setSummaryExportedOk] = useState(false);
  // Bumped by DocumentsSection whenever its files change (upload/delete) —
  // FindingsSection only checks for an estimate once on mount, so without
  // this signal, uploading one wouldn't enable "Run Vault Review" until the
  // page was reloaded.
  const [filesVersion, setFilesVersion] = useState(0);

  const load = useCallback(async () => {
    const [claimData, itemRows] = await Promise.all([fetchClaim(id), fetchClaimItems(id)]);
    setClaim(claimData);
    setRows(itemRows);
    const photos = await fetchPhotosForClaimItems(itemRows.map((r) => r.id));
    setPhotosByItemId(groupPhotosByItemId(photos));
  }, [id]);

  // Re-fetched (not locally patched) after any upload/delete — photo count
  // is small enough per item that a fresh round trip is simpler than
  // reconciling optimistic local state with what the server actually has.
  const reloadPhotos = useCallback(async () => {
    const photos = await fetchPhotosForClaimItems(rows.map((r) => r.id));
    setPhotosByItemId(groupPhotosByItemId(photos));
  }, [rows]);

  useEffect(() => {
    setLoading(true);
    load()
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [load]);

  const total = useMemo(() => claimTotal(rows), [rows]);

  async function handleStatusChange(e) {
    const status = e.target.value;
    setClaim((c) => ({ ...c, status }));
    await updateClaim(id, { status }).catch((err) => setError(err.message));
  }

  function updateRowLocal(rowId, fields) {
    setRows((prev) => prev.map((r) => (r.id === rowId ? { ...r, ...fields } : r)));
  }

  async function persistRow(row) {
    try {
      await updateClaimItem(row.id, {
        quantity: Number(row.quantity) || 0,
        custom_amount: row.custom_amount === "" ? null : row.custom_amount,
        note: row.note,
      });
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleRemove(rowId) {
    setRows((prev) => prev.filter((r) => r.id !== rowId));
    try {
      await deleteClaimItem(rowId);
    } catch (err) {
      setError(err.message);
      load();
    }
  }

  // Fetches findings/files fresh at export time (rather than lifting their
  // state up from FindingsSection/DocumentsSection) so the summary always
  // reflects the latest decisions and uploads, and the two sections stay
  // self-contained.
  async function handleExportSummary() {
    setExportingSummary(true);
    setError("");
    setSummaryExportedOk(false);
    try {
      const [findings, files] = await Promise.all([fetchFindings(id), fetchReviewFiles(id)]);
      const doc = await generateReviewSummaryPdf({ claim, rows, findings, files, profile });
      const claimLabel = claim.claim_number || claim.insured_name || claim.project_type || "review";
      doc.save(`Review Summary - ${claimLabel}.pdf`);
      await createLetterRecord({
        claimId: id,
        templateKey: "review_summary",
        pdfMeta: { generatedAt: new Date().toISOString(), itemCount: rows.length, findingCount: findings.length },
      });
      setSummaryExportedOk(true);
    } catch (err) {
      setError(`PDF downloaded, but we couldn't save a record of it: ${err.message}`);
    } finally {
      setExportingSummary(false);
    }
  }

  if (loading) {
    return <div className="container-vault py-10 text-white/60">Loading review…</div>;
  }

  if (error && !claim) {
    return <div className="container-vault py-10 font-semibold text-red-400">{error}</div>;
  }

  if (!claim) {
    return <div className="container-vault py-10 text-white/60">Review not found.</div>;
  }

  return (
    <div className="container-vault py-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to="/claims" className="text-sm text-white/50 hover:text-white">
            ← All reviews
          </Link>
          <h1 className="mt-1 text-3xl font-extrabold text-white">
            {claim.project_type || claim.claim_number || claim.insured_name || "Untitled review"}
          </h1>
        </div>
        <div className="w-full sm:w-48">
          <Select value={claim.status} onChange={handleStatusChange}>
            {STATUS_OPTIONS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {/* Claim info */}
      <Card className="mt-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-extrabold text-white">Project info</h2>
          <button
            type="button"
            onClick={() => setEditingInfo((v) => !v)}
            className="text-sm font-semibold text-gold-500 hover:underline"
          >
            {editingInfo ? "Done" : "Edit"}
          </button>
        </div>

        {editingInfo ? (
          <ClaimInfoForm
            claim={claim}
            onSave={async (fields) => {
              const updated = await updateClaim(id, fields);
              setClaim(updated);
              setEditingInfo(false);
            }}
          />
        ) : (
          <dl className="mt-4 grid gap-4 sm:grid-cols-2">
            <InfoRow label="Project type" value={claim.project_type} />
            <InfoRow label="Trade" value={claim.trade} />
            <InfoRow label="Property location" value={claim.property_address} />
            <InfoRow label="Property state" value={claim.state ? stateName(claim.state) : null} />
            <InfoRow label="Insured / client name" value={claim.insured_name} />
            <InfoRow label="Estimate total" value={claim.estimate_total ? formatCurrency(claim.estimate_total) : null} />
            <InfoRow label="Date of loss" value={claim.date_of_loss} />
            <InfoRow label="Loss type" value={claim.loss_type} />
            <InfoRow label="Claim number" value={claim.claim_number} />
            <InfoRow label="Carrier" value={claim.carrier} />
            <InfoRow label="Adjuster name" value={claim.adjuster_name} />
            <div className="sm:col-span-2">
              <InfoRow label="Description" value={claim.description} />
            </div>
            <div className="sm:col-span-2">
              <InfoRow label="Notes" value={claim.notes} />
            </div>
          </dl>
        )}
      </Card>

      {/* Documents — estimate + supporting documentation upload */}
      <DocumentsSection claimId={id} onFilesChanged={() => setFilesVersion((v) => v + 1)} />

      {/* Photo Log — jobsite photos taken via the camera, each tagged with
          when and (if permitted) where it was taken. */}
      <PhotoLogSection claimId={id} filesVersion={filesVersion} />

      {/* Voice Notes — dictate a field note instead of typing it; Claude
          cleans up the raw transcript into a short, organized write-up. */}
      <VoiceNotesSection claimId={id} />

      {/* Vault Review — the analysis engine's findings, always pending
          human confirmation before anything reaches the claim. */}
      <FindingsSection claimId={id} claim={claim} onItemAdded={load} filesVersion={filesVersion} />

      {/* Attached items — wrapped together with the sticky total bar below so
          the bar's sticky containing block starts here, not at the top of
          the page. Without this wrapper, "sticky bottom-0" pins the bar to
          the viewport bottom from the moment the page is tall enough, even
          while the Documents section above is scrolled into view, hiding
          its upload buttons underneath the bar. */}
      <div className="relative mt-8">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-extrabold text-white">Attached items ({rows.length})</h2>
          <Button to={`/vault?claimId=${id}`} variant="secondary" className="px-4 py-2.5 text-sm">
            + Add from Vault
          </Button>
        </div>

        {rows.length === 0 ? (
          <Card className="mt-4 py-10 text-center text-white/50">
            Nothing attached yet. Add items from the Vault to start building this review's total.
          </Card>
        ) : (
          <div className="mt-4 space-y-3">
            {rows.map((row) => (
              <ClaimItemRow
                key={row.id}
                row={row}
                onLocalChange={(fields) => updateRowLocal(row.id, fields)}
                onBlurSave={() => persistRow(row)}
                onRemove={() => handleRemove(row.id)}
                photos={photosByItemId[row.id] || []}
                userId={user?.id}
                onPhotosChanged={reloadPhotos}
              />
            ))}
          </div>
        )}

        {/* Running total */}
        <div className="sticky bottom-0 z-20 mt-8 -mx-5 border-t border-navy-700/60 bg-navy-900/95 px-5 py-5 backdrop-blur sm:mx-0 sm:rounded-2xl sm:border">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-xs font-bold uppercase tracking-wide text-white/50">
                Running total
              </p>
              <p className="text-3xl font-extrabold text-gold-500">{formatCurrency(total)}</p>
            </div>
            {/* Full-width, stacked below sm so both buttons stay large,
                easy-to-hit tap targets instead of two medium buttons
                crammed onto one line; unchanged inline row at sm+. */}
            <div className="grid grid-cols-1 gap-2 sm:flex sm:w-auto sm:items-center sm:gap-3">
              <Button
                as="button"
                type="button"
                variant="secondary"
                className="w-full sm:w-auto"
                onClick={handleExportSummary}
                disabled={exportingSummary}
              >
                {exportingSummary ? "Exporting…" : "Export Review Summary"}
              </Button>
              <Button
                to={`/claims/${id}/letter`}
                variant={rows.length === 0 ? "ghost" : "primary"}
                className={`w-full sm:w-auto ${rows.length === 0 ? "pointer-events-none opacity-40" : ""}`}
                aria-disabled={rows.length === 0}
              >
                Generate letter
              </Button>
            </div>
          </div>
        </div>
      </div>

      {summaryExportedOk && (
        <p className="mt-4 text-sm font-semibold text-gold-500">
          Review Summary PDF downloaded and saved to this review.
        </p>
      )}
      {error && <p className="mt-4 text-sm font-semibold text-red-400">{error}</p>}
    </div>
  );
}

function InfoRow({ label, value }) {
  return (
    <div>
      <dt className="text-xs font-bold uppercase tracking-wide text-white/40">{label}</dt>
      <dd className="mt-1 text-sm text-white">{value || "—"}</dd>
    </div>
  );
}

function ClaimInfoForm({ claim, onSave }) {
  const [form, setForm] = useState({
    project_type: claim.project_type || "",
    trade: claim.trade || "",
    property_address: claim.property_address || "",
    state: claim.state || SUPPORTED_STATES[0].code,
    insured_name: claim.insured_name || "",
    estimate_total: claim.estimate_total ?? "",
    date_of_loss: claim.date_of_loss || "",
    loss_type: claim.loss_type || "",
    claim_number: claim.claim_number || "",
    carrier: claim.carrier || "",
    adjuster_name: claim.adjuster_name || "",
    description: claim.description || "",
    notes: claim.notes || "",
  });
  const [saving, setSaving] = useState(false);

  function set(field) {
    return (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    const cleaned = Object.fromEntries(
      Object.entries(form).map(([k, v]) => [k, v === "" ? null : v]),
    );
    if (cleaned.estimate_total !== null) cleaned.estimate_total = Number(cleaned.estimate_total);
    await onSave(cleaned);
    setSaving(false);
  }

  return (
    <form onSubmit={handleSubmit} className="mt-4 space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Project type">
          <Input value={form.project_type} onChange={set("project_type")} />
        </Field>
        <Field label="Trade">
          <Select value={form.trade} onChange={set("trade")}>
            <option value="">Select…</option>
            {TRADES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Property location">
          <Input value={form.property_address} onChange={set("property_address")} />
        </Field>
        <Field label="Property state">
          <Select value={form.state} onChange={set("state")}>
            {SUPPORTED_STATES.map((s) => (
              <option key={s.code} value={s.code}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Insured / client name">
          <Input value={form.insured_name} onChange={set("insured_name")} />
        </Field>
        <Field label="Estimate total ($)">
          <Input type="number" min="0" step="0.01" value={form.estimate_total} onChange={set("estimate_total")} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date of loss">
          <Input type="date" value={form.date_of_loss} onChange={set("date_of_loss")} />
        </Field>
        <Field label="Loss type">
          <Select value={form.loss_type} onChange={set("loss_type")}>
            <option value="">Select…</option>
            {LOSS_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Claim number">
          <Input value={form.claim_number} onChange={set("claim_number")} />
        </Field>
        <Field label="Carrier">
          <Input value={form.carrier} onChange={set("carrier")} />
        </Field>
      </div>
      <Field label="Adjuster name">
        <Input value={form.adjuster_name} onChange={set("adjuster_name")} />
      </Field>
      <Field label="Description">
        <Textarea rows={2} value={form.description} onChange={set("description")} />
      </Field>
      <Field label="Notes">
        <Textarea rows={2} value={form.notes} onChange={set("notes")} />
      </Field>
      <Button as="button" type="submit" disabled={saving} className="w-full sm:w-auto">
        {saving ? "Saving…" : "Save project info"}
      </Button>
    </form>
  );
}

const FILE_TYPE_LABEL = { estimate: "Estimate", photo: "Photo", document: "Document" };

function DocumentsSection({ claimId, onFilesChanged }) {
  const { user, profile } = useAuth();
  const maxFiles = maxReviewFilesForPlan(profile?.plan);
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const estimateInputRef = useRef(null);
  const docsInputRef = useRef(null);
  const cameraInputRef = useRef(null);

  const load = useCallback(() => {
    fetchReviewFiles(claimId)
      .then(setFiles)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [claimId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleFiles(fileList, defaultType) {
    const incoming = Array.from(fileList);
    if (files.length + incoming.length > maxFiles) {
      setError(`You can attach up to ${maxFiles} files per review.`);
      return;
    }
    setError("");
    setUploading(true);
    try {
      for (const file of incoming) {
        const invalidReason = validateReviewFile(file);
        if (invalidReason) {
          setError(`${file.name}: ${invalidReason}`);
          continue;
        }
        const fileType = defaultType === "auto" ? (file.type.startsWith("image/") ? "photo" : "document") : defaultType;
        const row = await uploadReviewFile({ claimId, userId: user.id, file, fileType });
        setFiles((prev) => [...prev, row]);
      }
      onFilesChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setUploading(false);
    }
  }

  // Separate from handleFiles above: a camera capture is always exactly one
  // photo, tagged with the moment and (best-effort, permission-dependent)
  // location it was taken — the point of the photo log. A plain
  // "Upload documentation" pick from the file library skips that tagging
  // (see uploadPhotoLogEntry's own comment for why).
  async function handleTakePhoto(fileList) {
    const file = fileList[0];
    if (!file) return;
    if (files.length + 1 > maxFiles) {
      setError(`You can attach up to ${maxFiles} files per review.`);
      return;
    }
    const invalidReason = validateReviewFile(file);
    if (invalidReason) {
      setError(invalidReason);
      return;
    }
    setError("");
    setUploading(true);
    try {
      const row = await uploadPhotoLogEntry({ claimId, userId: user.id, file });
      setFiles((prev) => [...prev, row]);
      onFilesChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setUploading(false);
    }
  }

  async function handleView(file) {
    try {
      const url = await getReviewFileSignedUrl(file.storage_path);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleDelete(file) {
    setFiles((prev) => prev.filter((f) => f.id !== file.id));
    try {
      await deleteReviewFile({ id: file.id, storagePath: file.storage_path });
      onFilesChanged?.();
    } catch (e) {
      setError(e.message);
      load();
    }
  }

  const estimateFiles = files.filter((f) => f.file_type === "estimate");
  const docFiles = files.filter((f) => f.file_type !== "estimate");

  return (
    <div className="mt-8">
      <h2 className="text-lg font-extrabold text-white">Documents</h2>
      <p className="mt-1 text-sm text-white/50">
        More documentation produces a better review — the estimate plus photos, scope notes, or
        measurements.
      </p>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Card>
          <h3 className="font-bold text-white">Estimate</h3>
          <p className="mt-1 text-xs text-white/50">Your Xactimate PDF export or other estimate document.</p>
          <FileList files={estimateFiles} loading={loading} onView={handleView} onDelete={handleDelete} />
          <input
            ref={estimateInputRef}
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp,image/heic"
            className="hidden"
            onChange={(e) => {
              handleFiles(e.target.files, "estimate");
              e.target.value = "";
            }}
          />
          <Button
            as="button"
            type="button"
            variant="secondary"
            className="mt-4 w-full text-sm"
            disabled={uploading}
            onClick={() => estimateInputRef.current?.click()}
          >
            {uploading ? "Uploading…" : "Upload estimate"}
          </Button>
        </Card>

        <Card>
          <h3 className="font-bold text-white">Documentation</h3>
          <p className="mt-1 text-xs text-white/50">
            Photos, scope notes, measurements, invoices — as many as apply.
          </p>
          <FileList files={docFiles} loading={loading} onView={handleView} onDelete={handleDelete} />
          <input
            ref={docsInputRef}
            type="file"
            multiple
            accept="application/pdf,image/jpeg,image/png,image/webp,image/heic"
            className="hidden"
            onChange={(e) => {
              handleFiles(e.target.files, "auto");
              e.target.value = "";
            }}
          />
          <Button
            as="button"
            type="button"
            variant="secondary"
            className="mt-4 w-full text-sm"
            disabled={uploading}
            onClick={() => docsInputRef.current?.click()}
          >
            {uploading ? "Uploading…" : "Upload documentation"}
          </Button>
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              handleTakePhoto(e.target.files);
              e.target.value = "";
            }}
          />
          <Button
            as="button"
            type="button"
            variant="secondary"
            className="mt-2 flex w-full items-center justify-center gap-2 text-sm"
            disabled={uploading}
            onClick={() => cameraInputRef.current?.click()}
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"
              />
              <circle cx="12" cy="13" r="3.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {uploading ? "Uploading…" : "Take photo (adds to photo log)"}
          </Button>
        </Card>
      </div>

      {error && <p className="mt-3 text-sm font-semibold text-red-400">{error}</p>}
    </div>
  );
}

// Photo Log — a timeline of jobsite photos, each tagged with when (and, if
// location permission was granted, where) it was taken. Separate from the
// flat file list in DocumentsSection above: this is what makes "Take
// photo" worth using over a regular upload — a reviewer can see a photo
// was actually taken on-site, not pulled from a camera roll later.
function PhotoLogSection({ claimId, filesVersion }) {
  const [photos, setPhotos] = useState([]);
  const [urls, setUrls] = useState({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchReviewFiles(claimId)
      .then(async (files) => {
        const photoFiles = files
          .filter((f) => f.file_type === "photo")
          .sort((a, b) => new Date(b.captured_at || b.created_at) - new Date(a.captured_at || a.created_at));
        const signedUrlPairs = await Promise.all(
          photoFiles.map((f) => getReviewFileSignedUrl(f.storage_path).then((url) => [f.id, url])),
        );
        if (cancelled) return;
        setPhotos(photoFiles);
        setUrls(Object.fromEntries(signedUrlPairs));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [claimId, filesVersion]);

  // No separate loading/empty states — DocumentsSection above already
  // establishes the page's loading context, and an empty photo log with
  // nothing uploaded yet doesn't need its own empty-state card.
  if (loading || photos.length === 0) return null;

  return (
    <div className="mt-8">
      <h2 className="text-lg font-extrabold text-white">Photo Log</h2>
      <p className="mt-1 text-sm text-white/50">
        Photos taken with "Take photo," newest first.
      </p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {photos.map((photo) => (
          <Card key={photo.id}>
            {urls[photo.id] && (
              <a href={urls[photo.id]} target="_blank" rel="noopener noreferrer">
                <img
                  src={urls[photo.id]}
                  alt={photo.file_name}
                  className="h-40 w-full rounded-lg object-cover"
                />
              </a>
            )}
            <p className="mt-3 text-xs font-semibold text-white">
              {formatDateTime(photo.captured_at || photo.created_at)}
            </p>
            {photo.latitude != null && photo.longitude != null ? (
              <a
                href={`https://www.google.com/maps?q=${photo.latitude},${photo.longitude}`}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-block text-xs text-gold-500 hover:underline"
              >
                View location on map
              </a>
            ) : (
              <p className="mt-1 text-xs text-white/40">Location not available</p>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}

// Voice Notes — dictation via the browser's built-in SpeechRecognition (no
// vendor, no API key, nothing streamed anywhere but the browser itself
// until the contractor chooses to save). Safari tends to end a listening
// session after a pause rather than staying open indefinitely the way
// Chrome does; recognitionRef's onend handler below treats that the same
// as a deliberate stop so nothing spoken is lost either way — it just
// means tapping "Resume" to keep adding to the same draft.
function getSpeechRecognitionCtor() {
  if (typeof window === "undefined") return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function VoiceNotesSection({ claimId }) {
  const [notes, setNotes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [listening, setListening] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState("");
  const [expandedRawId, setExpandedRawId] = useState(null);
  const recognitionRef = useRef(null);
  const finalTranscriptRef = useRef("");

  const load = useCallback(() => {
    fetchVoiceNotes(claimId)
      .then(setNotes)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [claimId]);

  useEffect(() => {
    load();
  }, [load]);

  const supported = !!getSpeechRecognitionCtor();

  function startListening() {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    setError("");
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";

    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) {
          finalTranscriptRef.current = `${finalTranscriptRef.current} ${result[0].transcript}`.trim();
        } else {
          interim += result[0].transcript;
        }
      }
      setDraft(`${finalTranscriptRef.current} ${interim}`.trim());
    };
    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      setError(`Dictation error: ${event.error}`);
    };
    // Fires both on a deliberate stop() and on Safari's own pause-timeout —
    // either way, listening is just no longer active; the draft itself is
    // untouched (see finalTranscriptRef) so "Resume" below can keep adding
    // to it.
    recognition.onend = () => setListening(false);

    recognitionRef.current = recognition;
    finalTranscriptRef.current = draft;
    recognition.start();
    setListening(true);
  }

  function stopListening() {
    recognitionRef.current?.stop();
  }

  async function handleSave() {
    const transcript = draft.trim();
    if (!transcript) return;
    stopListening();
    setSaving(true);
    setError("");
    try {
      const note = await createVoiceNote({ claimId, transcript });
      setNotes((prev) => [note, ...prev]);
      setDraft("");
      finalTranscriptRef.current = "";
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  function discardDraft() {
    stopListening();
    setDraft("");
    finalTranscriptRef.current = "";
    setError("");
  }

  function startEditing(note) {
    setEditingId(note.id);
    setEditDraft(note.note);
  }

  async function saveEdit(note) {
    try {
      const updated = await updateVoiceNote(note.id, { note: editDraft.trim() || note.note });
      setNotes((prev) => prev.map((n) => (n.id === note.id ? updated : n)));
      setEditingId(null);
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleDelete(note) {
    setNotes((prev) => prev.filter((n) => n.id !== note.id));
    try {
      await deleteVoiceNote(note.id);
    } catch (e) {
      setError(e.message);
      load();
    }
  }

  return (
    <div className="mt-8">
      <h2 className="text-lg font-extrabold text-white">Voice Notes</h2>
      <p className="mt-1 text-sm text-white/50">
        Dictate a field note out loud — Vault cleans it up into a short, organized write-up you
        can edit before it's kept on this review.
      </p>

      {!supported ? (
        <Card className="mt-4">
          <p className="text-sm text-white/60">
            Voice dictation isn't supported in this browser. Try Chrome or Safari on your phone
            or computer.
          </p>
        </Card>
      ) : (
        <Card className="mt-4">
          {listening && (
            <div className="mb-3 flex items-center gap-2 text-sm font-bold text-gold-500">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-gold-500" />
              Listening…
            </div>
          )}
          <Textarea
            rows={4}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Tap Record and start talking — what you say will show up here."
          />
          {/* The Record button especially is the one most likely to get
              tapped one-handed, on-site, possibly with gloves — full-width
              and large below sm; the compact inline row (unchanged) takes
              over at sm and up. */}
          <div className="mt-3 grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
            {!listening ? (
              <Button
                as="button"
                type="button"
                onClick={startListening}
                className="w-full py-3 text-base sm:w-auto sm:px-4 sm:py-2 sm:text-sm"
              >
                {draft ? "Resume recording" : "Record"}
              </Button>
            ) : (
              <Button
                as="button"
                type="button"
                variant="secondary"
                onClick={stopListening}
                className="w-full py-3 text-base sm:w-auto sm:px-4 sm:py-2 sm:text-sm"
              >
                Stop
              </Button>
            )}
            <Button
              as="button"
              type="button"
              onClick={handleSave}
              disabled={!draft.trim() || saving}
              className="w-full py-3 text-base sm:w-auto sm:px-4 sm:py-2 sm:text-sm"
            >
              {saving ? "Cleaning up…" : "Save note"}
            </Button>
            {draft && (
              <Button
                as="button"
                type="button"
                variant="ghost"
                onClick={discardDraft}
                className="w-full py-3 text-base sm:w-auto sm:px-4 sm:py-2 sm:text-sm"
              >
                Discard
              </Button>
            )}
          </div>
        </Card>
      )}

      {error && <p className="mt-3 text-sm font-semibold text-red-400">{error}</p>}

      {!loading && notes.length > 0 && (
        <div className="mt-4 space-y-3">
          {notes.map((note) => (
            <Card key={note.id}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <h3 className="text-base font-extrabold text-white">{note.title}</h3>
                <span className="text-xs text-white/40">{formatDateTime(note.created_at)}</span>
              </div>

              {editingId === note.id ? (
                <div className="mt-3">
                  <Textarea rows={4} value={editDraft} onChange={(e) => setEditDraft(e.target.value)} />
                  <div className="mt-2 flex gap-2">
                    <Button as="button" type="button" onClick={() => saveEdit(note)} className="px-4 py-2 text-sm">
                      Save
                    </Button>
                    <Button
                      as="button"
                      type="button"
                      variant="secondary"
                      onClick={() => setEditingId(null)}
                      className="px-4 py-2 text-sm"
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="mt-2 whitespace-pre-wrap text-sm text-white/80">{note.note}</p>
              )}

              {editingId !== note.id && (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => startEditing(note)}
                    className="text-xs font-semibold text-gold-500 hover:underline"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandedRawId((v) => (v === note.id ? null : note.id))}
                    className="text-xs font-semibold text-white/50 hover:text-white"
                  >
                    {expandedRawId === note.id ? "Hide what you said" : "Show what you said"}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(note)}
                    className="text-xs font-semibold text-white/50 hover:text-red-400"
                  >
                    Delete
                  </button>
                </div>
              )}

              {expandedRawId === note.id && (
                <p className="mt-2 rounded-lg bg-navy-950/50 p-3 text-xs text-white/50">
                  {note.raw_transcript}
                </p>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

const SCOPE_STATUS_LABEL = {
  not_found_in_estimate: "Potentially Missing",
  quantity_mismatch: "Quantity May Not Match Documented Scope",
  code_required: "Code Reference May Apply — Verify",
};

const CONFIDENCE_LABEL = { high: "High", medium: "Medium", low: "Low" };
const DECIDED_STATUS_LABEL = { added: "Added", dismissed: "Dismissed", needs_info: "Needs more info" };

// Human-in-the-loop, always: this component never adds anything to the
// claim or asserts a dollar amount is owed on its own. Every finding sits
// as status "new" until the contractor explicitly clicks Add to Review,
// Dismiss, or Needs More Information — see review_findings' RLS in
// migration.sql, which only lets the client update a finding's status, not
// create one; only review-analyze.js (service-role) can do that.
function FindingsSection({ claimId, claim, onItemAdded, filesVersion }) {
  const { user } = useAuth();
  const [hasEstimate, setHasEstimate] = useState(false);
  const [checkingFiles, setCheckingFiles] = useState(true);
  const [findings, setFindings] = useState([]);
  const [loadingFindings, setLoadingFindings] = useState(true);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actingId, setActingId] = useState(null);

  const loadFindings = useCallback(() => {
    setLoadingFindings(true);
    fetchFindings(claimId)
      .then(setFindings)
      .catch((e) => setActionError(e.message))
      .finally(() => setLoadingFindings(false));
  }, [claimId]);

  useEffect(() => {
    fetchReviewFiles(claimId)
      .then((files) => setHasEstimate(files.some((f) => f.file_type === "estimate")))
      .finally(() => setCheckingFiles(false));
    loadFindings();
    // filesVersion: bumped by the sibling DocumentsSection on upload/delete
    // — without it, this only ran once on mount and never found out about
    // an estimate uploaded after the page loaded.
  }, [claimId, loadFindings, filesVersion]);

  async function handleRun() {
    setRunning(true);
    setRunError("");
    try {
      // runAnalysis returns as soon as the review starts, not when it's
      // done — the AI call itself runs in a Netlify Background Function
      // (it can genuinely take longer than any synchronous request is
      // allowed to), so pollRun watches the run row until it finishes.
      const { runId } = await runAnalysis(claimId);
      await pollRun(runId);
      loadFindings();
    } catch (e) {
      setRunError(e.message);
    } finally {
      setRunning(false);
    }
  }

  async function handleAction(finding, action) {
    setActingId(finding.id);
    setActionError("");
    try {
      if (action === "added") {
        if (!finding.item_id) throw new Error("This finding isn't linked to a specific Vault item.");
        const claimItem = await addClaimItem({
          claimId,
          itemId: finding.item_id,
          quantity: finding.suggested_quantity || 1,
          // supplement_narrative is ready-to-use letter language the model
          // drafted specifically for this (see estimateAnalysisService.js)
          // — this is what actually shows up in the generated letter now,
          // not just an internal citation. Falls back to the old behavior
          // for findings generated before this field existed.
          note:
            finding.supplement_narrative ||
            (finding.evidence ? `Vault Review: ${finding.evidence}` : "Added from Vault Review"),
        });
        const updated = await updateFindingStatus(finding.id, "added", { claim_item_id: claimItem.id });
        setFindings((prev) => prev.map((f) => (f.id === finding.id ? updated : f)));
        logEvent("findings_added", user?.id, { claim_id: claimId, finding_id: finding.id });
        onItemAdded?.();
      } else {
        const updated = await updateFindingStatus(finding.id, action);
        setFindings((prev) => prev.map((f) => (f.id === finding.id ? updated : f)));
      }
    } catch (e) {
      setActionError(e.message);
    } finally {
      setActingId(null);
    }
  }

  const pending = findings.filter((f) => f.status === "new");
  const decided = findings.filter((f) => f.status !== "new");
  const addedFindings = findings.filter((f) => f.status === "added");
  const summaryLow = addedFindings.reduce(
    (sum, f) => sum + (f.items?.low_amount ?? 0) * (f.suggested_quantity || 1),
    0,
  );
  const summaryHigh = addedFindings.reduce(
    (sum, f) => sum + (f.items?.high_amount ?? 0) * (f.suggested_quantity || 1),
    0,
  );

  return (
    <div className="mt-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-extrabold text-white">Vault Review</h2>
          <p className="mt-1 text-sm text-white/50">
            Potential scope gaps worth a second look — you decide what applies.
          </p>
        </div>
        <Button
          as="button"
          type="button"
          onClick={handleRun}
          disabled={running || !hasEstimate || checkingFiles}
          className="w-full py-3 text-base sm:w-auto sm:px-5 sm:py-2.5 sm:text-sm"
        >
          {running ? "Reviewing…" : findings.length > 0 ? "Run Vault Review again" : "Run Vault Review"}
        </Button>
      </div>

      {!checkingFiles && !hasEstimate && (
        <p className="mt-3 text-sm text-white/40">Upload an estimate above to run a review.</p>
      )}

      {runError && (
        <Card className="mt-4 border-red-500/40 bg-red-500/5">
          <p className="text-sm font-semibold text-red-400">{runError}</p>
          <Button
            as="button"
            type="button"
            variant="secondary"
            className="mt-3 w-full py-3 text-base sm:w-auto sm:px-4 sm:py-2 sm:text-sm"
            onClick={handleRun}
          >
            Try again
          </Button>
        </Card>
      )}

      {running && (
        <Card className="mt-4 flex items-center gap-3">
          <div className="h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-navy-600 border-t-gold-500" />
          <p className="text-sm text-white/70">Comparing your estimate against the Vault…</p>
        </Card>
      )}

      {!loadingFindings && findings.length > 0 && (
        <>
          <Card className="mt-4 bg-navy-900/60">
            <div className="grid gap-4 sm:grid-cols-4">
              <SummaryStat
                label="Original estimate"
                value={claim.estimate_total ? formatCurrency(claim.estimate_total) : "—"}
              />
              <SummaryStat label="Potential scope items identified" value={findings.length} />
              <SummaryStat label="Selected for review" value={addedFindings.length} />
              <SummaryStat
                label="Potential Scope Value for Review"
                value={summaryHigh > 0 ? formatRange(summaryLow, summaryHigh) : "—"}
              />
            </div>
            <p className="mt-4 text-xs leading-relaxed text-white/40">
              These figures are review estimates only. They are not a guarantee of payment,
              coverage, reimbursement, or claim outcome.
            </p>
          </Card>

          {actionError && <p className="mt-3 text-sm font-semibold text-red-400">{actionError}</p>}

          <div className="mt-4 space-y-3">
            {pending.map((f) => (
              <FindingCard
                key={f.id}
                finding={f}
                acting={actingId === f.id}
                onAction={(a) => handleAction(f, a)}
              />
            ))}
          </div>

          {decided.length > 0 && (
            <div className="mt-4 space-y-2">
              <p className="text-xs font-bold uppercase tracking-wide text-white/40">Already reviewed</p>
              {decided.map((f) => (
                <div
                  key={f.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-navy-700/60 bg-navy-950/40 px-3 py-2 text-sm"
                >
                  <span className="text-white/70">{f.title}</span>
                  <span
                    className={`text-xs font-bold uppercase tracking-wide ${
                      f.status === "added" ? "text-gold-500" : "text-white/40"
                    }`}
                  >
                    {DECIDED_STATUS_LABEL[f.status] ?? f.status}
                  </span>
                </div>
              ))}
            </div>
          )}

          <p className="mt-6 text-xs leading-relaxed text-white/40">{ANALYSIS_DISCLAIMER}</p>
        </>
      )}
    </div>
  );
}

function SummaryStat({ label, value }) {
  return (
    <div>
      <p className="text-xs font-bold uppercase tracking-wide text-white/50">{label}</p>
      <p className="mt-1 text-xl font-extrabold text-white">{value}</p>
    </div>
  );
}

function FindingCard({ finding, acting, onAction }) {
  const item = finding.items;
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-gold-500">
            {SCOPE_STATUS_LABEL[finding.scope_status] ?? finding.scope_status}
          </p>
          <h3 className="mt-1 text-lg font-extrabold text-white">{finding.title}</h3>
        </div>
        <ConfidenceBadge confidence={finding.confidence} />
      </div>

      <p className="mt-3 text-sm leading-relaxed text-white/70">
        <span className="font-semibold text-white/90">Why Vault flagged it: </span>
        {finding.reason}
      </p>

      {finding.evidence && (
        <p className="mt-2 text-sm text-white/60">
          <span className="font-semibold text-white/80">Supporting documentation: </span>
          {finding.evidence}
        </p>
      )}

      {finding.supplement_narrative && (
        <div className="mt-3 rounded-lg border border-gold-500/30 bg-gold-500/5 p-3">
          <p className="text-xs font-bold uppercase tracking-wide text-gold-500">
            Letter language, drafted by Vault
          </p>
          <p className="mt-1 text-sm text-white/80">{finding.supplement_narrative}</p>
          <p className="mt-1 text-xs text-white/40">
            Review before use — this becomes the line's note if you add it to your letter.
          </p>
        </div>
      )}

      <dl className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
        {(finding.xactimate_code || item?.xactimate_code) && (
          <div>
            <dt className="font-bold uppercase tracking-wide text-white/40">Xactimate</dt>
            <dd className="mt-0.5 text-white/70">{finding.xactimate_code || item?.xactimate_code}</dd>
          </div>
        )}
        {(finding.code_reference || item?.code_citation) && (
          <div>
            <dt className="font-bold uppercase tracking-wide text-white/40">Florida reference</dt>
            <dd className="mt-0.5 text-white/70">
              {finding.code_reference || item?.code_citation}
              <br />
              <span className="text-white/40">
                {item?.last_verified_date
                  ? `Verified ${formatDate(item.last_verified_date)} — verify applicability`
                  : "Not yet verified — verify before relying on this"}
              </span>
            </dd>
          </div>
        )}
        {finding.suggested_quantity && (
          <div>
            <dt className="font-bold uppercase tracking-wide text-white/40">Potential quantity</dt>
            <dd className="mt-0.5 text-white/70">
              {finding.suggested_quantity} {finding.suggested_unit || ""}
            </dd>
          </div>
        )}
        {item && (
          <div>
            <dt className="font-bold uppercase tracking-wide text-white/40">Typical range</dt>
            <dd className="mt-0.5 text-white/70">{formatRange(item.low_amount, item.high_amount, item.unit)}</dd>
          </div>
        )}
      </dl>

      <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-white/40">
        Verify before submission — this is not a determination that anything is owed.
      </p>

      {/* Stacked, full-width, larger tap targets below sm — these are the
          core "contractor decides" buttons, tapped constantly while
          standing in the field; the compact inline row (unchanged) takes
          back over at sm and up. */}
      <div className="mt-4 grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
        <Button
          as="button"
          type="button"
          className="w-full py-3 text-base sm:w-auto sm:px-4 sm:py-2 sm:text-sm"
          disabled={acting || !finding.item_id}
          onClick={() => onAction("added")}
          title={!finding.item_id ? "Not linked to a specific Vault item" : undefined}
        >
          {acting ? "Adding…" : "Add to Review"}
        </Button>
        <Button
          as="button"
          type="button"
          variant="secondary"
          className="w-full py-3 text-base sm:w-auto sm:px-4 sm:py-2 sm:text-sm"
          disabled={acting}
          onClick={() => onAction("dismissed")}
        >
          Dismiss
        </Button>
        <Button
          as="button"
          type="button"
          variant="ghost"
          className="w-full py-3 text-base sm:w-auto sm:px-4 sm:py-2 sm:text-sm"
          disabled={acting}
          onClick={() => onAction("needs_info")}
        >
          Needs More Information
        </Button>
      </div>
    </Card>
  );
}

function ConfidenceBadge({ confidence }) {
  const styles = {
    high: "border-emerald-500/40 bg-emerald-500/10 text-emerald-400",
    medium: "border-gold-500/40 bg-gold-500/10 text-gold-500",
    low: "border-white/20 bg-white/5 text-white/60",
  };
  return (
    <span
      className={`shrink-0 rounded-full border px-3 py-1 text-xs font-bold uppercase tracking-wide ${
        styles[confidence] ?? styles.low
      }`}
    >
      Confidence: {CONFIDENCE_LABEL[confidence] ?? confidence}
    </span>
  );
}

function FileList({ files, loading, onView, onDelete }) {
  if (loading) return <p className="mt-3 text-xs text-white/40">Loading…</p>;
  if (files.length === 0) return <p className="mt-3 text-xs text-white/40">Nothing uploaded yet.</p>;

  return (
    <ul className="mt-3 space-y-2">
      {files.map((f) => (
        <li
          key={f.id}
          className="flex items-center justify-between gap-2 rounded-lg border border-navy-700/60 bg-navy-950/60 px-3 py-2"
        >
          <button
            type="button"
            onClick={() => onView(f)}
            className="min-w-0 flex-1 truncate text-left text-sm font-semibold text-white hover:text-gold-500"
            title={f.file_name}
          >
            {f.file_name}
          </button>
          <span className="shrink-0 text-xs text-white/40">
            {FILE_TYPE_LABEL[f.file_type]} · {formatBytes(f.size_bytes)}
          </span>
          <button
            type="button"
            onClick={() => onDelete(f)}
            aria-label={`Remove ${f.file_name}`}
            className="shrink-0 rounded-md p-1 text-white/40 hover:bg-navy-700 hover:text-red-400"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M6 18 18 6" />
            </svg>
          </button>
        </li>
      ))}
    </ul>
  );
}

function ClaimItemRow({ row, onLocalChange, onBlurSave, onRemove, photos, userId, onPhotosChanged }) {
  const item = row.items;
  const unitPlaceholder = midpoint(item?.low_amount, item?.high_amount);
  const total = lineTotal(row);

  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div>
          <span className="rounded-full border border-navy-500 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white/50">
            {categoryLabel(item?.category)}
          </span>
          <h3 className="mt-1.5 font-bold text-white">{item?.title}</h3>
          <p className="text-xs text-white/50">
            {[item?.xactimate_code, item?.code_citation].filter(Boolean).join(" · ")}
          </p>
          <p className="text-xs text-white/40">
            Typical: {formatRange(item?.low_amount, item?.high_amount, item?.unit)}
          </p>
        </div>
        <button
          type="button"
          onClick={onRemove}
          aria-label="Remove item"
          className="shrink-0 rounded-lg p-2 text-white/40 hover:bg-navy-700 hover:text-red-400"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M6 18 18 6" />
          </svg>
        </button>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Qty">
          <Input
            type="number"
            min="0"
            step="0.01"
            value={row.quantity}
            onChange={(e) => onLocalChange({ quantity: e.target.value })}
            onBlur={onBlurSave}
          />
        </Field>
        <Field label={`$ / ${item?.unit || "unit"}`}>
          <Input
            type="number"
            min="0"
            step="0.01"
            placeholder={unitPlaceholder.toFixed(2)}
            value={row.custom_amount ?? ""}
            onChange={(e) =>
              onLocalChange({ custom_amount: e.target.value === "" ? null : Number(e.target.value) })
            }
            onBlur={onBlurSave}
          />
        </Field>
        <div className="col-span-2 sm:col-span-1">
          <Field label="Note">
            <Input
              value={row.note || ""}
              onChange={(e) => onLocalChange({ note: e.target.value })}
              onBlur={onBlurSave}
              placeholder="Optional"
            />
          </Field>
        </div>
        <div className="flex flex-col justify-end">
          <p className="text-xs font-bold uppercase tracking-wide text-white/40">Line total</p>
          <p className="text-lg font-extrabold text-white">{formatCurrency(total)}</p>
        </div>
      </div>

      <PhotoEvidence claimItemId={row.id} photos={photos} userId={userId} onPhotosChanged={onPhotosChanged} />
    </Card>
  );
}
