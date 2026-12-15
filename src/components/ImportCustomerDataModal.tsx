import React, { useState, useRef, useEffect } from 'react';
import {
  UploadCloud,
  FileSpreadsheet,
  FileText,
  Sparkles,
  X,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
  Database,
  RefreshCw,
  FileCheck,
  Columns,
  AlertTriangle
} from 'lucide-react';
import { CANONICAL_CSV_FIELDS, inspectCsvText } from '../utils/csvMapper';

interface ValidationPreviewResult {
  totalRows: number;
  validRowsCount: number;
  failedRowsCount: number;
  newlyAddedCount: number;
  overwrittenCount: number;
  skippedCount: number;
  errors: Array<{ row: number; field: string; reason: string }>;
}

interface ImportCustomerDataModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportCustomers: (payload: {
    rawCsv?: string;
    rawPdfBase64?: string;
    fileType?: 'csv' | 'pdf';
    fileName?: string;
    deduplicationMode?: 'overwrite' | 'skip';
    validateOnly?: boolean;
    importValidOnly?: boolean;
    columnMapping?: Record<string, string>;
  }) => Promise<any>;
  onLoadDemoData: () => Promise<number | void>;
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
  onImportSuccess?: () => void;
  onNavigate?: (view: string) => void;
}

export const ImportCustomerDataModal: React.FC<ImportCustomerDataModalProps> = ({
  isOpen,
  onClose,
  onImportCustomers,
  onLoadDemoData,
  onShowToast,
  onImportSuccess,
  onNavigate
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileType, setFileType] = useState<'csv' | 'pdf' | null>(null);
  const [rawCsvText, setRawCsvText] = useState<string>('');
  const [rawPdfBase64, setRawPdfBase64] = useState<string>('');
  const [rawHeaders, setRawHeaders] = useState<string[]>([]);
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({});
  const [deduplicationMode, setDeduplicationMode] = useState<'overwrite' | 'skip'>('overwrite');
  const [previewRows, setPreviewRows] = useState<Record<string, string>[]>([]);
  const [totalRowsCount, setTotalRowsCount] = useState<number>(0);
  const [validationPreview, setValidationPreview] = useState<ValidationPreviewResult | null>(null);
  const [isValidating, setIsValidating] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);

  const csvInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  const missingRequiredFields = CANONICAL_CSV_FIELDS.filter(
    (f) => f.required && !columnMapping[f.key]
  ).map((f) => f.key);

  const runDryValidation = async (
    csvText: string,
    fileName: string,
    mapping: Record<string, string>,
    dedup: 'overwrite' | 'skip'
  ) => {
    const missing = CANONICAL_CSV_FIELDS.filter((f) => f.required && !mapping[f.key]).map((f) => f.key);
    if (!csvText || missing.length > 0) {
      setValidationPreview(null);
      return;
    }

    setIsValidating(true);
    setValidationError(null);
    try {
      const res = await onImportCustomers({
        rawCsv: csvText,
        fileName,
        fileType: 'csv',
        deduplicationMode: dedup,
        validateOnly: true,
        columnMapping: mapping
      });
      setValidationPreview({
        totalRows: res.totalRows ?? 0,
        validRowsCount: res.validRowsCount ?? 0,
        failedRowsCount: res.failedRowsCount ?? 0,
        newlyAddedCount: res.newlyAddedCount ?? 0,
        overwrittenCount: res.overwrittenCount ?? 0,
        skippedCount: res.skippedCount ?? 0,
        errors: Array.isArray(res.errors) ? res.errors : []
      });
    } catch (err: any) {
      setValidationPreview(null);
      setValidationError(err?.message || 'Validation preview failed. Please review mapped columns.');
    } finally {
      setIsValidating(false);
    }
  };

  useEffect(() => {
    if (isOpen && fileType === 'csv' && rawCsvText && selectedFile && missingRequiredFields.length === 0) {
      runDryValidation(rawCsvText, selectedFile.name, columnMapping, deduplicationMode);
    }
  }, [columnMapping, deduplicationMode]);

  if (!isOpen) return null;

  const resetFileState = () => {
    setSelectedFile(null);
    setFileType(null);
    setRawCsvText('');
    setRawPdfBase64('');
    setRawHeaders([]);
    setColumnMapping({});
    setPreviewRows([]);
    setTotalRowsCount(0);
    setValidationPreview(null);
    setValidationError(null);
    if (csvInputRef.current) csvInputRef.current.value = '';
    if (pdfInputRef.current) pdfInputRef.current.value = '';
  };

  const handleClose = () => {
    if (!isProcessing) {
      resetFileState();
      onClose();
    }
  };

  const handleDownloadTemplate = () => {
    const csvCols = [
      'email',
      'mrr',
      'signup_date',
      'customer_id',
      'company_name',
      'plan',
      'last_login_days_ago',
      'open_support_tickets',
      'payment_status',
      'renewal_date'
    ].join(',');
    const sampleRows = [
      'founder@acmeworks.io,2400,2025-01-15,cust_101,Acme Corporation,Enterprise,22,3,Current,2026-06-15',
      'finance@apexcloud.co,1200,2024-11-20,cust_102,Apex Cloud Ltd,Growth,14,1,Failed,2026-06-01',
      'ops@streamline.dev,299,2025-06-01,cust_103,StreamLine App,Starter,2,0,Current,2026-08-01'
    ].join('\n');
    const blob = new Blob([`${csvCols}\n${sampleRows}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'churnveda_customer_import_template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCsvFile = (file: File) => {
    setValidationError(null);
    setValidationPreview(null);
    setSelectedFile(file);
    setFileType('csv');

    const reader = new FileReader();
    reader.onload = (e) => {
      const text = (e.target?.result as string) || '';
      if (!text.trim()) {
        setValidationError('The selected CSV file is empty. Please choose a file with customer records.');
        return;
      }

      const inspection = inspectCsvText(text);
      if (inspection.rawHeaders.length === 0) {
        setValidationError('CSV file contains no readable headers.');
        return;
      }

      setRawCsvText(text);
      setRawHeaders(inspection.rawHeaders);
      setColumnMapping(inspection.initialMapping);
      setPreviewRows(inspection.previewRows);
      setTotalRowsCount(inspection.totalRows);
    };

    reader.onerror = () => {
      setValidationError('Failed to read the CSV file. Please try again.');
    };

    reader.readAsText(file);
  };

  const handlePdfFile = (file: File) => {
    setValidationError(null);
    setValidationPreview(null);
    setSelectedFile(file);
    setFileType('pdf');

    const reader = new FileReader();
    reader.onload = (e) => {
      const base64Data = e.target?.result as string;
      if (!base64Data) {
        setValidationError('Failed to read the PDF file.');
        return;
      }
      setRawPdfBase64(base64Data);
    };

    reader.onerror = () => {
      setValidationError('Failed to read the PDF file.');
    };

    reader.readAsDataURL(file);
  };

  const handleCsvChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (!file.name.toLowerCase().endsWith('.csv')) {
        setValidationError('Please select a valid .csv file.');
        return;
      }
      handleCsvFile(file);
    }
  };

  const handlePdfChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (!file.name.toLowerCase().endsWith('.pdf')) {
        setValidationError('Please select a valid .pdf file.');
        return;
      }
      handlePdfFile(file);
    }
  };

  const handleConfirmImport = async () => {
    if (!selectedFile || isProcessing) return;
    if (typeof onImportCustomers !== 'function') {
      setValidationError('Import service is not available. Please refresh and try again.');
      return;
    }
    if (fileType === 'csv' && missingRequiredFields.length > 0) {
      setValidationError(`Please map required fields before importing: ${missingRequiredFields.join(', ')}`);
      return;
    }

    setIsProcessing(true);
    setValidationError(null);

    try {
      let res: any;
      if (fileType === 'csv') {
        res = await onImportCustomers({
          rawCsv: rawCsvText,
          fileName: selectedFile.name,
          fileType: 'csv',
          deduplicationMode,
          importValidOnly: true,
          columnMapping
        });
        const importedCount = res?.importedCount ?? res?.validRowsCount ?? totalRowsCount;
        if (onShowToast) {
          onShowToast(
            `Imported ${importedCount} customer record(s) from ${selectedFile.name}` +
              (res?.failedRowsCount ? ` (${res.failedRowsCount} row(s) skipped due to validation errors).` : '.'),
            'success'
          );
        }
      } else if (fileType === 'pdf') {
        res = await onImportCustomers({
          rawPdfBase64,
          fileName: selectedFile.name,
          fileType: 'pdf',
          deduplicationMode
        });
        const importedCount = res?.importedCount ?? res?.validRowsCount ?? totalRowsCount;
        if (onShowToast) onShowToast(`Parsed and imported ${importedCount} customer accounts from ${selectedFile.name}.`, 'success');
      }
      if (onImportSuccess) {
        onImportSuccess();
      }
      handleClose();
    } catch (err: any) {
      console.error('Import failed:', err);
      const isAuthErr =
        err?.isAuthError ||
        err?.status === 401 ||
        err?.message?.toLowerCase().includes('authentication') ||
        err?.message?.toLowerCase().includes('sign in') ||
        err?.message?.toLowerCase().includes('unauthorized');
      if (isAuthErr) {
        setValidationError('Your authentication session has expired. Please sign in to import customer data.');
      } else {
        setValidationError(err?.message || 'Failed to import customer records. Please check the mapped fields and row values.');
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleTryDemoData = async () => {
    setIsProcessing(true);
    setValidationError(null);
    try {
      await onLoadDemoData();
      if (onShowToast) {
        onShowToast('Sample sandbox dataset loaded. You can clear sample records anytime.', 'success');
      }
      handleClose();
    } catch (err: any) {
      console.error('Failed to load demo data:', err);
      setValidationError(err?.message || 'Failed to load demo dataset. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-gray-900/60 backdrop-blur-xs">
      <div className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl border border-gray-200 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-6 py-5 border-b border-gray-100 flex items-center justify-between bg-gradient-to-r from-blue-50/70 via-indigo-50/30 to-white">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-900 text-white flex items-center justify-center shadow-xs">
              <UploadCloud className="w-5 h-5 text-blue-200" />
            </div>
            <div>
              <h2 className="text-lg font-black text-gray-900 tracking-tight">Import Customer Data</h2>
              <p className="text-xs text-gray-500">
                Map columns, inspect validation errors &amp; duplicates, and confirm import.
              </p>
            </div>
          </div>

          <button
            onClick={handleClose}
            disabled={isProcessing}
            className="text-gray-400 hover:text-gray-600 p-1.5 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {validationError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div className="flex-1 space-y-2">
                <p>{validationError}</p>
                {validationError.toLowerCase().includes('sign in') && onNavigate && (
                  <button
                    type="button"
                    onClick={() => {
                      handleClose();
                      onNavigate('login');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
                  >
                    <span>Sign In to Your Workspace</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          <input
            type="file"
            ref={csvInputRef}
            onChange={handleCsvChange}
            accept=".csv,text/csv"
            className="hidden"
          />
          <input
            type="file"
            ref={pdfInputRef}
            onChange={handlePdfChange}
            accept=".pdf,application/pdf"
            className="hidden"
          />

          {!selectedFile ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <button
                  type="button"
                  onClick={() => csvInputRef.current?.click()}
                  className="p-5 border-2 border-dashed border-blue-900/30 hover:border-blue-900 bg-blue-50/30 hover:bg-blue-50/70 rounded-2xl text-left transition-all group cursor-pointer flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="w-10 h-10 rounded-xl bg-blue-900 text-white flex items-center justify-center shadow-xs">
                      <FileSpreadsheet className="w-5 h-5 text-blue-200" />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <span>Upload CSV</span>
                        <ArrowRight className="w-3.5 h-3.5 text-blue-900 opacity-0 group-hover:opacity-100 transition-opacity" />
                      </div>
                      <p className="text-xs text-gray-600 mt-1">
                        Interactive column mapper included — works with Stripe, Razorpay, HubSpot, or custom sheets.
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 pt-3 border-t border-blue-100 text-[11px] font-semibold text-blue-900">
                    Supports .csv files
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => pdfInputRef.current?.click()}
                  className="p-5 border-2 border-dashed border-gray-300 hover:border-indigo-600 bg-gray-50/50 hover:bg-indigo-50/40 rounded-2xl text-left transition-all group cursor-pointer flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="w-10 h-10 rounded-xl bg-indigo-900 text-white flex items-center justify-center shadow-xs">
                      <FileText className="w-5 h-5 text-indigo-200" />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                        <span>Upload PDF</span>
                        <ArrowRight className="w-3.5 h-3.5 text-indigo-900 opacity-0 group-hover:opacity-100 transition-opacity" />
                      </div>
                      <p className="text-xs text-gray-600 mt-1">
                        Extract tabular billing customer reports exported in PDF format.
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 pt-3 border-t border-gray-200 text-[11px] font-semibold text-indigo-900">
                    Supports .pdf files
                  </div>
                </button>
              </div>

              <div className="p-4 bg-gray-50 rounded-xl border border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-gray-700">
                  <span className="font-bold text-gray-900 block">Required fields: email, mrr, signup_date</span>
                  <span className="text-[11px] text-gray-500">
                    Optional usage &amp; support fields improve churn prediction without inventing missing telemetry.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="px-3 py-1.5 bg-white border border-gray-300 hover:bg-gray-100 text-gray-800 rounded-lg text-xs font-semibold shrink-0 cursor-pointer"
                >
                  Download CSV Template
                </button>
              </div>

              <div className="p-4 bg-gradient-to-r from-amber-50 to-amber-100/50 rounded-2xl border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-amber-950 font-bold text-xs">
                    <Sparkles className="w-4 h-4 text-amber-600" />
                    <span>Explore Sample Sandbox Dataset</span>
                  </div>
                  <p className="text-xs text-amber-800">
                    Load labeled sample B2B SaaS accounts clearly separated from your real customers.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleTryDemoData}
                  disabled={isProcessing}
                  className="px-4 py-2 bg-amber-700 hover:bg-amber-800 text-white rounded-xl text-xs font-bold shadow-xs transition-colors shrink-0 cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Database className="w-3.5 h-3.5" />
                  <span>Load Sample Data</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Selected File Card */}
              <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-xl flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-lg bg-blue-900 text-white flex items-center justify-center shrink-0">
                    {fileType === 'pdf' ? <FileText className="w-4 h-4" /> : <FileCheck className="w-4 h-4 text-emerald-400" />}
                  </div>
                  <div>
                    <div className="text-xs font-bold text-gray-900">{selectedFile.name}</div>
                    <div className="text-[11px] text-gray-500">
                      {(selectedFile.size / 1024).toFixed(1)} KB • {fileType === 'csv' ? `${totalRowsCount} data rows detected` : 'PDF Document'}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={resetFileState}
                  disabled={isProcessing}
                  className="text-xs font-semibold text-blue-900 hover:underline cursor-pointer"
                >
                  Choose Different File
                </button>
              </div>

              {/* Interactive Column Mapper (CSV) */}
              {fileType === 'csv' && (
                <div className="border border-gray-200 rounded-xl p-4 space-y-3 bg-gray-50/70">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-gray-900">
                      <Columns className="w-4 h-4 text-blue-900" />
                      <span>Map CSV Columns to Churnveda Fields</span>
                    </div>
                    {missingRequiredFields.length > 0 ? (
                      <span className="text-[11px] font-bold text-red-700">
                        Missing required mapping: {missingRequiredFields.join(', ')}
                      </span>
                    ) : (
                      <span className="text-[11px] font-semibold text-emerald-700 flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" /> All required fields mapped
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-56 overflow-y-auto pr-1">
                    {CANONICAL_CSV_FIELDS.map((field) => (
                      <div key={field.key} className="bg-white border border-gray-200 rounded-lg p-2.5 flex flex-col gap-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-bold text-gray-900">
                            {field.label}
                            {field.required && <span className="text-red-600 ml-0.5">*</span>}
                          </span>
                          <span className="font-mono text-[10px] text-gray-400">{field.key}</span>
                        </div>
                        <select
                          value={columnMapping[field.key] || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setColumnMapping((prev) => {
                              const next = { ...prev };
                              if (val) next[field.key] = val;
                              else delete next[field.key];
                              return next;
                            });
                          }}
                          className={`w-full px-2 py-1.5 border rounded text-xs ${
                            field.required && !columnMapping[field.key]
                              ? 'border-red-300 bg-red-50/50 text-red-900'
                              : 'border-gray-300 bg-white text-gray-800'
                          }`}
                        >
                          <option value="">— Do not map —</option>
                          {rawHeaders.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>

                  {/* Duplicate Handling */}
                  <div className="pt-2 border-t border-gray-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <span className="font-semibold text-gray-800">Duplicate Email / ID Handling:</span>
                    <div className="flex items-center gap-4">
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="modal_dedup"
                          checked={deduplicationMode === 'overwrite'}
                          onChange={() => setDeduplicationMode('overwrite')}
                        />
                        <span>Update existing records</span>
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="modal_dedup"
                          checked={deduplicationMode === 'skip'}
                          onChange={() => setDeduplicationMode('skip')}
                        />
                        <span>Skip duplicates</span>
                      </label>
                    </div>
                  </div>
                </div>
              )}

              {/* Server Dry-Run Validation Preview */}
              {fileType === 'csv' && (isValidating || validationPreview) && (
                <div className="border border-slate-200 rounded-xl p-4 space-y-2.5 bg-white">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-900">
                    <span>Pre-Import Validation &amp; Duplicate Check</span>
                    {isValidating && (
                      <span className="text-blue-700 font-medium flex items-center gap-1">
                        <RefreshCw className="w-3 h-3 animate-spin" /> Validating rows...
                      </span>
                    )}
                  </div>

                  {validationPreview && (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs tabular-nums">
                        <div className="p-2 bg-emerald-50 border border-emerald-200 rounded-lg">
                          <span className="text-[10px] text-emerald-700 block">Valid Rows</span>
                          <span className="text-base font-bold text-emerald-950">{validationPreview.validRowsCount}</span>
                        </div>
                        <div className="p-2 bg-blue-50 border border-blue-200 rounded-lg">
                          <span className="text-[10px] text-blue-700 block">New Accounts</span>
                          <span className="text-base font-bold text-blue-950">{validationPreview.newlyAddedCount}</span>
                        </div>
                        <div className="p-2 bg-slate-50 border border-slate-200 rounded-lg">
                          <span className="text-[10px] text-slate-600 block">
                            {deduplicationMode === 'overwrite' ? 'Will Update' : 'Will Skip'}
                          </span>
                          <span className="text-base font-bold text-slate-900">
                            {deduplicationMode === 'overwrite'
                              ? validationPreview.overwrittenCount
                              : validationPreview.skippedCount}
                          </span>
                        </div>
                        <div className="p-2 bg-amber-50 border border-amber-200 rounded-lg">
                          <span className="text-[10px] text-amber-800 block">Row Errors</span>
                          <span className="text-base font-bold text-amber-950">{validationPreview.failedRowsCount}</span>
                        </div>
                      </div>

                      {validationPreview.errors.length > 0 && (
                        <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-950 space-y-1 max-h-28 overflow-y-auto">
                          <div className="font-bold flex items-center gap-1">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
                            <span>Rows with missing or invalid values (will be skipped on import):</span>
                          </div>
                          {validationPreview.errors.slice(0, 10).map((err, i) => (
                            <div key={i}>
                              Row {err.row} · <span className="font-mono">{err.field}</span>: {err.reason}
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Data Rows Preview Table */}
              {fileType === 'csv' && previewRows.length > 0 && (
                <div className="space-y-1.5">
                  <span className="text-xs font-bold text-gray-900 block">
                    Sample Preview (First {previewRows.length} rows):
                  </span>
                  <div className="border border-gray-200 rounded-xl overflow-hidden shadow-2xs max-h-44 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-gray-50 text-gray-700 font-semibold border-b border-gray-200">
                        <tr>
                          {rawHeaders.slice(0, 6).map((h) => (
                            <th key={h} className="px-3 py-2 whitespace-nowrap">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 bg-white">
                        {previewRows.map((row, rIdx) => (
                          <tr key={rIdx} className="hover:bg-gray-50/60">
                            {rawHeaders.slice(0, 6).map((h) => (
                              <td key={h} className="px-3 py-2 whitespace-nowrap text-gray-700 font-mono text-[11px]">
                                {row[h] || <span className="text-gray-400 italic">empty</span>}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* PDF Preview Notice */}
              {fileType === 'pdf' && (
                <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-xl space-y-1.5 text-xs text-indigo-950">
                  <div className="font-bold flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-indigo-700" />
                    <span>PDF Document Ready for Extraction</span>
                  </div>
                  <p className="text-indigo-800 text-[11px] leading-relaxed">
                    Customer tables detected in your PDF will be parsed and deduplicated into your workspace.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleClose}
            disabled={isProcessing}
            className="px-4 py-2 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-xl text-xs font-semibold cursor-pointer"
          >
            Cancel
          </button>

          {selectedFile ? (
            <button
              type="button"
              onClick={handleConfirmImport}
              disabled={
                isProcessing ||
                isValidating ||
                (fileType === 'csv' && (missingRequiredFields.length > 0 || (validationPreview !== null && validationPreview.validRowsCount === 0)))
              }
              className="px-5 py-2.5 bg-blue-900 hover:bg-blue-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition-colors flex items-center gap-2 cursor-pointer"
            >
              {isProcessing ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Importing Data...</span>
                </>
              ) : (
                <>
                  <UploadCloud className="w-3.5 h-3.5" />
                  <span>
                    {fileType === 'csv' && validationPreview
                      ? `Confirm & Import ${validationPreview.validRowsCount} Valid Row(s)`
                      : 'Confirm & Import'}
                  </span>
                </>
              )}
            </button>
          ) : (
            <div className="text-[11px] text-gray-500">
              Select CSV, PDF, or Sample Sandbox to continue
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
