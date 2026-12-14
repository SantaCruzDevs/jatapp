import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { createClient } from '@/lib/supabase/client';
import { calculateTaxSurcharge } from './company-account';
import { CompanyTaxMode } from '@/types/database.types';
import { formatTicketCode } from './tickets';
import {
  buildCompanyIndicatorDetails,
  computeCorporateStatementReconciliation,
  CorporateAdjustmentInput,
  CorporatePaymentInput,
  CorporateRideInput,
  fetchPaginatedRows,
  getLaPazDateString,
  getLaPazDayBoundsIso,
  getLaPazPeriodDateStrings,
} from '@/lib/reports/dashboard-kpis';

export interface StatementTicketItem {
  ride_id: string;
  ticket_code: string;
  ride_code: string;
  date_formatted: string;
  requester_person: string;
  origin: string;
  destination: string;
  route: string;
  movil_number: string;
  total_fare: number;
  amount_applied: number;
  pending_amount: number;
}

export interface StatementSummaryData {
  total_pending_tickets: number;
  subtotal_base: number;
  tax_mode: string;
  tax_rate_label: string;
  tax_amount: number;
  total_charges: number;
  total_applied: number;
  total_pending: number;
  overpayment_credit: number; // Saldo a favor real (solo si saldo consolidado < 0)
  // Campos de conciliación del período
  opening_balance: number;
  period_charges: number;
  period_adjustments: number;
  period_payments: number;
  closing_balance: number;
}

export interface StatementCompanyData {
  id: string;
  business_name: string;
  nit: string;
  email?: string | null;
}

export interface CorporateStatementPayload {
  company: StatementCompanyData;
  summary: StatementSummaryData;
  tickets: StatementTicketItem[];
  period_label: string;
  generation_date: string;
}

/**
 * Fetches pending tickets and calculates full reconciled financial statement for a company.
 * Uses America/La_Paz bounds, paginated batch queries, and exact reconciliation:
 *   opening_balance + period_charges + period_adjustments - period_payments === closing_balance
 */
export async function getPendingStatementData(
  companyId: string,
  periodFilter: 'all_pending' | 'current_month' | 'last_month' | 'custom' = 'all_pending',
  customStart?: string,
  customEnd?: string
): Promise<{ payload: CorporateStatementPayload | null; error: Error | null }> {
  try {
    const supabase = createClient();

    // 1. Fetch company details
    const { data: company, error: compErr } = await supabase
      .from('companies')
      .select('id, business_name, nit, tax_mode')
      .eq('id', companyId)
      .single();

    if (compErr || !company) {
      return { payload: null, error: new Error('Empresa no encontrada.') };
    }

    // 2. Resolve America/La_Paz bounds
    let startIso: string | undefined;
    let endIso: string | undefined;
    const todayLaPaz = getLaPazDateString(new Date());

    if (periodFilter === 'current_month') {
      const { startStr, endStr } = getLaPazPeriodDateStrings(todayLaPaz, 'month');
      const bounds = getLaPazDayBoundsIso(startStr, endStr);
      startIso = bounds.startIso;
      endIso = bounds.endIso;
    } else if (periodFilter === 'last_month') {
      const y = Number(todayLaPaz.slice(0, 4));
      const m = Number(todayLaPaz.slice(5, 7));
      const prevY = m === 1 ? y - 1 : y;
      const prevM = m === 1 ? 12 : m - 1;
      const prevRef = `${prevY}-${String(prevM).padStart(2, '0')}-01`;
      const { startStr, endStr } = getLaPazPeriodDateStrings(prevRef, 'month');
      const bounds = getLaPazDayBoundsIso(startStr, endStr);
      startIso = bounds.startIso;
      endIso = bounds.endIso;
    } else if (periodFilter === 'custom' && customStart && customEnd) {
      const sStr = customStart.slice(0, 10);
      const eStr = customEnd.slice(0, 10);
      const bounds = getLaPazDayBoundsIso(sStr, eStr);
      startIso = bounds.startIso;
      endIso = bounds.endIso;
    }

    interface RawStatementRide {
      id: string;
      ride_code: string;
      requester_person?: string | null;
      pickup_address?: string | null;
      destination_address?: string | null;
      total_fare: number | string | null;
      created_at: string;
      status: string;
      payment_method: string;
      effective_tax_mode?: CompanyTaxMode | null;
      driver?: { movil_number?: number } | { movil_number?: number }[] | null;
    }

    // 3. Fetch all completed Ticket rides, payments, and adjustments in paginated batches
    const [ridesRes, paymentsRes, adjustmentsRes] = await Promise.all([
      fetchPaginatedRows<RawStatementRide>(async (from, to) => {
        const res = await supabase
          .from('rides')
          .select(`
            id,
            ride_code,
            requester_person,
            pickup_address,
            destination_address,
            total_fare,
            created_at,
            status,
            payment_method,
            effective_tax_mode,
            driver:drivers (
              movil_number
            )
          `)
          .eq('company_id', companyId)
          .eq('status', 'completed')
          .ilike('payment_method', 'Ticket')
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);
        return { data: (res.data as RawStatementRide[] | null) ?? null, error: res.error };
      }),
      fetchPaginatedRows<CorporatePaymentInput>(async (from, to) => {
        const res = await supabase
          .from('company_payments')
          .select('id, amount, applied_amount, overpayment_amount, payment_date, payment_method, reference_number, notes, payment_status')
          .eq('company_id', companyId)
          .order('id', { ascending: true })
          .range(from, to);
        return { data: (res.data as CorporatePaymentInput[] | null) ?? null, error: res.error };
      }),
      fetchPaginatedRows<CorporateAdjustmentInput>(async (from, to) => {
        const res = await supabase
          .from('company_adjustments')
          .select('id, amount, adjustment_type, adjustment_status, reason, created_at')
          .eq('company_id', companyId)
          .order('id', { ascending: true })
          .range(from, to);
        return { data: (res.data as CorporateAdjustmentInput[] | null) ?? null, error: res.error };
      }),
    ]);

    if (ridesRes.error || !ridesRes.data) {
      return { payload: null, error: ridesRes.error || new Error('Error al consultar carreras.') };
    }
    if (paymentsRes.error || !paymentsRes.data) {
      return { payload: null, error: paymentsRes.error || new Error('Error al consultar pagos.') };
    }
    if (adjustmentsRes.error || !adjustmentsRes.data) {
      return { payload: null, error: adjustmentsRes.error || new Error('Error al consultar ajustes.') };
    }

    const taxMode = ((company.tax_mode as CompanyTaxMode) || 'SIN_FACTURA') as CompanyTaxMode;
    const endMs = endIso ? new Date(endIso).getTime() : null;

    // Fetch corporate ticket codes & payment allocations in batches
    const allRideIds = ridesRes.data.map((r) => r.id);
    const ticketMap = new Map<string, string>();
    const allocationsList: { ride_id: string; payment_id: string; amount_applied: number | string }[] = [];

    for (let i = 0; i < allRideIds.length; i += 500) {
      const chunk = allRideIds.slice(i, i + 500);
      const [ctRes, alRes] = await Promise.all([
        supabase.from('corporate_tickets').select('ride_id, ticket_code').in('ride_id', chunk),
        supabase.from('company_payment_allocations').select('ride_id, payment_id, amount_applied').in('ride_id', chunk),
      ]);
      if (ctRes.error) return { payload: null, error: new Error(ctRes.error.message) };
      if (alRes.error) return { payload: null, error: new Error(alRes.error.message) };
      (ctRes.data || []).forEach((ct) => ticketMap.set(ct.ride_id, ct.ticket_code));
      (alRes.data || []).forEach((al) => allocationsList.push(al));
    }

    const normalizedRides: CorporateRideInput[] = ridesRes.data.map((r) => {
      const driverObj = Array.isArray(r.driver) ? r.driver[0] : r.driver;
      return {
        id: r.id,
        ride_code: r.ride_code,
        ticket_code: formatTicketCode(r.ride_code, ticketMap.get(r.id)),
        requester_person: r.requester_person,
        pickup_address: r.pickup_address,
        destination_address: r.destination_address,
        movil_number: driverObj?.movil_number ?? null,
        total_fare: r.total_fare,
        status: r.status,
        payment_method: r.payment_method,
        effective_tax_mode: r.effective_tax_mode ?? null,
        created_at: r.created_at,
      };
    });

    // 4. Period reconciliation (opening + period_charges + period_adjustments - period_payments = closing)
    const recon = computeCorporateStatementReconciliation(
      taxMode,
      normalizedRides,
      paymentsRes.data,
      adjustmentsRes.data,
      startIso,
      endIso
    );

    // 5. Pending tickets detail up to cutoff (endIso)
    const ridesUpToCutoff = endMs !== null
      ? normalizedRides.filter((r) => new Date(r.created_at).getTime() <= endMs)
      : normalizedRides;
    const paymentsUpToCutoff = endMs !== null
      ? paymentsRes.data.filter((p) => new Date(p.payment_date).getTime() <= endMs)
      : paymentsRes.data;
    const adjustmentsUpToCutoff = endMs !== null
      ? adjustmentsRes.data.filter((a) => new Date(a.created_at).getTime() <= endMs)
      : adjustmentsRes.data;

    const details = buildCompanyIndicatorDetails(
      taxMode,
      ridesUpToCutoff,
      paymentsUpToCutoff,
      adjustmentsUpToCutoff,
      allocationsList
    );

    const rideLookup = new Map(ridesUpToCutoff.map((r) => [r.id, r]));
    const tickets: StatementTicketItem[] = details.pending_debt_items.map((pt) => {
      const orig = rideLookup.get(pt.ride_id);
      const origin = (orig?.pickup_address || '').trim() || 'No registrado';
      const destination = (orig?.destination_address || '').trim() || 'No registrado';
      const dateFormatted = new Date(pt.date).toLocaleDateString('es-BO', {
        timeZone: 'America/La_Paz',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      });
      return {
        ride_id: pt.ride_id,
        ticket_code: pt.ticket_code,
        ride_code: orig?.ride_code || pt.ticket_code,
        date_formatted: dateFormatted,
        requester_person: orig?.requester_person || 'Solicitante general',
        origin,
        destination,
        route: `${origin} → ${destination}`,
        movil_number: orig?.movil_number ? `${orig.movil_number}` : '—',
        total_fare: Number(orig?.total_fare || 0),
        amount_applied: pt.applied_amount,
        pending_amount: pt.pending_amount,
      };
    });

    const periodTaxBreakdown = calculateTaxSurcharge(recon.period_charges_base, taxMode);
    const totalAppliedOnPending = details.pending_debt_items.reduce((s, t) => s + t.applied_amount, 0);

    return {
      payload: {
        company: {
          id: company.id,
          business_name: company.business_name,
          nit: company.nit || 'Sin NIT',
        },
        summary: {
          total_pending_tickets: tickets.length,
          subtotal_base: recon.period_charges_base,
          tax_mode: taxMode,
          tax_rate_label: periodTaxBreakdown.tax_rate_label,
          tax_amount: recon.period_charges_tax,
          total_charges: recon.period_charges_total,
          total_applied: Number(totalAppliedOnPending.toFixed(2)),
          total_pending: recon.final_pending_debt,
          overpayment_credit: recon.credit_balance,
          opening_balance: recon.opening_balance,
          period_charges: recon.period_charges_total,
          period_adjustments: recon.period_adjustments,
          period_payments: recon.period_payments,
          closing_balance: recon.closing_balance,
        },
        tickets,
        period_label: formatPeriodLabel(periodFilter, customStart, customEnd),
        generation_date: new Date().toLocaleString('es-BO', { timeZone: 'America/La_Paz' }),
      },
      error: null,
    };
  } catch (err: unknown) {
    return { payload: null, error: (err as Error) };
  }
}

function formatPeriodLabel(
  periodFilter: string,
  customStart?: string,
  customEnd?: string
): string {
  if (periodFilter === 'current_month') return 'Mes Actual';
  if (periodFilter === 'last_month') return 'Mes Anterior';
  if (periodFilter === 'custom' && customStart && customEnd) {
    const s = new Date(customStart).toLocaleDateString('es-BO');
    const e = new Date(customEnd).toLocaleDateString('es-BO');
    return `Del ${s} al ${e}`;
  }
  return 'Todos los pendientes';
}

/**
 * Generates professional jsPDF document for corporate account statement.
 */
/**
 * Generates professional jsPDF document for corporate account statement in Letter size.
 */
export function generateCorporateStatementPDF(payload: CorporateStatementPayload): {
  pdfBlob: Blob;
  pdfArrayBuffer: ArrayBuffer;
  fileName: string;
} {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'letter', // 215.9 x 279.4 mm
  });

  const pageWidth = 215.9;
  const pageHeight = 279.4;
  const marginX = 15;
  const contentWidth = pageWidth - marginX * 2; // 185.9 mm
  const rightX = marginX + contentWidth; // 200.9 mm

  const primaryColor = [15, 23, 42]; // #0F172A Dark Slate
  const brandYellow = [253, 222, 18]; // #FDDE12 MotoJAT Yellow
  const textColor = [51, 65, 85]; // #334155 Slate
  const roseColor = [225, 29, 72]; // #E11D48 Rose

  // Header branding banner
  doc.setFillColor(primaryColor[0], primaryColor[1], primaryColor[2]);
  doc.rect(0, 0, pageWidth, 28, 'F');

  // Yellow accent line
  doc.setFillColor(brandYellow[0], brandYellow[1], brandYellow[2]);
  doc.rect(0, 28, pageWidth, 2, 'F');

  // MotoJAT Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(255, 255, 255);
  doc.text('MOTOJAT', marginX, 14);

  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(brandYellow[0], brandYellow[1], brandYellow[2]);
  doc.text('MOTOSERVI JUSTO A TIEMPO S.R.L. — COBRANZAS CORPORATIVAS', marginX, 21);

  // Document Title
  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text('ESTADO DE CUENTA CORPORATIVO', rightX, 16, { align: 'right' });

  // Company Details & Statement Metadata Header Box
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(marginX, 34, contentWidth, 26, 2, 2, 'FD');

  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(primaryColor[0], primaryColor[1], primaryColor[2]);
  doc.text(payload.company.business_name, marginX + 4, 42);

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(textColor[0], textColor[1], textColor[2]);
  doc.text(`NIT: ${payload.company.nit}`, marginX + 4, 48);
  doc.text(`Período Consultado: ${payload.period_label}`, marginX + 4, 54);

  doc.text(`Fecha de Emisión: ${payload.generation_date}`, rightX - 4, 42, { align: 'right' });
  doc.text(`Moneda: Bolivianos (Bs.)`, rightX - 4, 48, { align: 'right' });
  doc.text(`Documento de Conciliación`, rightX - 4, 54, { align: 'right' });

  // Financial Summary Cards Box
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(marginX, 64, contentWidth, 22, 2, 2, 'F');

  const cardCols = payload.summary.overpayment_credit > 0 ? 5 : 4;
  const colW = contentWidth / cardCols;

  // Card 1: Tickets
  doc.setFontSize(7);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(148, 163, 184);
  doc.text('TICKETS PENDIENTES', marginX + 4, 71);
  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text(`${payload.summary.total_pending_tickets}`, marginX + 4, 80);

  // Card 2: Total Servicios
  doc.setFontSize(7);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(148, 163, 184);
  doc.text('TOTAL SERVICIOS', marginX + colW + 4, 71);
  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text(`Bs. ${payload.summary.subtotal_base.toFixed(2)}`, marginX + colW + 4, 80);

  // Card 3: Impuesto
  doc.setFontSize(7);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(148, 163, 184);
  doc.text('IMPUESTO', marginX + colW * 2 + 4, 71);
  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text(`Bs. ${payload.summary.tax_amount.toFixed(2)}`, marginX + colW * 2 + 4, 80);

  // Card 4: Saldo Pendiente Actual (deuda neta consolidada)
  doc.setFontSize(7);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(253, 222, 18);
  doc.text('SALDO PENDIENTE', marginX + colW * 3 + 4, 71);
  doc.setFontSize(12);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(253, 222, 18);
  doc.text(`Bs. ${payload.summary.total_pending.toFixed(2)}`, marginX + colW * 3 + 4, 80);

  // Card 5 (Optional): Saldo a favor
  if (payload.summary.overpayment_credit > 0) {
    doc.setFontSize(7);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(56, 189, 248);
    doc.text('SALDO A FAVOR', marginX + colW * 4 + 4, 71);
    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(56, 189, 248);
    doc.text(`Bs. ${payload.summary.overpayment_credit.toFixed(2)}`, marginX + colW * 4 + 4, 80);
  }

  // Table Data Preparation: Fecha, Nº Ticket, Nº Móvil, Origen, Destino, Saldo Pendiente
  const tableHead = [
    ['Fecha', 'Nº Ticket', 'Nº Móvil', 'Origen', 'Destino', 'Pendiente'],
  ];

  const tableBody = payload.tickets.map((t) => [
    t.date_formatted,
    t.ticket_code,
    t.movil_number,
    t.origin,
    t.destination,
    `Bs. ${t.pending_amount.toFixed(2)}`,
  ]);

  if (tableBody.length === 0) {
    tableBody.push([
      '—',
      '—',
      '—',
      'No existen tickets pendientes de pago a la fecha.',
      '—',
      'Bs. 0.00',
    ]);
  }

  // AutoTable configuration for Letter format
  autoTable(doc, {
    startY: 90,
    head: tableHead,
    body: tableBody,
    theme: 'grid',
    margin: { left: marginX, right: marginX },
    headStyles: {
      fillColor: [15, 23, 42],
      textColor: [255, 255, 255],
      fontSize: 8,
      fontStyle: 'bold',
      halign: 'left',
    },
    bodyStyles: {
      fontSize: 7.5,
      textColor: [51, 65, 85],
      cellPadding: 2.5,
    },
    columnStyles: {
      0: { cellWidth: 27 }, // Fecha
      1: { cellWidth: 30, fontStyle: 'bold' }, // Nº Ticket
      2: { cellWidth: 18 }, // Nº Móvil
      3: { cellWidth: 46 }, // Origen
      4: { cellWidth: 46 }, // Destino
      5: { cellWidth: 18.9, halign: 'right', fontStyle: 'bold' }, // Monto
    },
    styles: {
      overflow: 'linebreak',
    },
    showHead: 'everyPage',
    didDrawPage: (data) => {
      const pageCount = (doc as unknown as { internal: { getNumberOfPages: () => number } }).internal.getNumberOfPages();

      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(148, 163, 184);

      // Line at bottom
      doc.setDrawColor(226, 232, 240);
      doc.line(marginX, pageHeight - 14, rightX, pageHeight - 14);

      // Document Footer Text
      doc.text(
        'MOTOSERVI JUSTO A TIEMPO S.R.L. — Estado de Cuenta Corporativo',
        marginX,
        pageHeight - 9
      );

      // Page X of Y
      doc.text(`Página ${data.pageNumber} de ${pageCount}`, rightX, pageHeight - 9, { align: 'right' });
    },
  });

  // Calculate position after table
  let finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 150;

  // If remaining vertical space is insufficient for summary box + signature (~80 mm required), start new page
  if (finalY + 80 > pageHeight - 20) {
    doc.addPage();
    finalY = 35;
  }

  // Final Financial Summary Box (Conciliación del Período)
  const summaryBoxWidth = 94;
  const summaryBoxX = rightX - summaryBoxWidth;
  const summaryBoxY = finalY + 6;
  const lineCount = 5 + (payload.summary.overpayment_credit > 0 ? 1 : 0);
  const boxHeight = lineCount * 5.5 + 7;

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(summaryBoxX, summaryBoxY, summaryBoxWidth, boxHeight, 2, 2, 'FD');

  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(primaryColor[0], primaryColor[1], primaryColor[2]);

  let currY = summaryBoxY + 5.5;
  doc.text('SALDO INICIAL:', summaryBoxX + 4, currY);
  doc.text(`Bs. ${payload.summary.opening_balance.toFixed(2)}`, summaryBoxX + summaryBoxWidth - 4, currY, { align: 'right' });

  currY += 5.5;
  doc.text('CARGOS DEL PERÍODO (c/Imp.):', summaryBoxX + 4, currY);
  doc.text(`+ Bs. ${payload.summary.period_charges.toFixed(2)}`, summaryBoxX + summaryBoxWidth - 4, currY, { align: 'right' });

  currY += 5.5;
  doc.text('AJUSTES / NOTAS:', summaryBoxX + 4, currY);
  const adjPrefix = payload.summary.period_adjustments >= 0 ? '+ ' : '- ';
  doc.text(`${adjPrefix}Bs. ${Math.abs(payload.summary.period_adjustments).toFixed(2)}`, summaryBoxX + summaryBoxWidth - 4, currY, { align: 'right' });

  currY += 5.5;
  doc.setTextColor(16, 185, 129); // Emerald
  doc.text('PAGOS DEL PERÍODO (-):', summaryBoxX + 4, currY);
  doc.text(`- Bs. ${payload.summary.period_payments.toFixed(2)}`, summaryBoxX + summaryBoxWidth - 4, currY, { align: 'right' });

  currY += 5.5;
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(roseColor[0], roseColor[1], roseColor[2]); // Rose
  doc.text('SALDO FINAL PENDIENTE:', summaryBoxX + 4, currY);
  doc.text(`Bs. ${payload.summary.total_pending.toFixed(2)}`, summaryBoxX + summaryBoxWidth - 4, currY, { align: 'right' });

  if (payload.summary.overpayment_credit > 0) {
    currY += 5.5;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(2, 132, 199);
    doc.text('SALDO A FAVOR REAL:', summaryBoxX + 4, currY);
    doc.text(`Bs. ${payload.summary.overpayment_credit.toFixed(2)}`, summaryBoxX + summaryBoxWidth - 4, currY, { align: 'right' });
  }

  // Signature and Administrative Footer Section
  const signatureY = summaryBoxY + boxHeight + 15;

  // Right Side: Formal Signature Line for Fabiana Pérez
  const sigBoxWidth = 70;
  const sigX = rightX - sigBoxWidth;

  doc.setDrawColor(100, 116, 139);
  doc.line(sigX, signatureY + 10, rightX, signatureY + 10);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(primaryColor[0], primaryColor[1], primaryColor[2]);
  doc.text('Fabiana Pérez', sigX + (sigBoxWidth / 2), signatureY + 16, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(textColor[0], textColor[1], textColor[2]);
  doc.text('Gerente', sigX + (sigBoxWidth / 2), signatureY + 21, { align: 'center' });
  doc.text('MOTOSERVI JUSTO A TIEMPO S.R.L.', sigX + (sigBoxWidth / 2), signatureY + 25, { align: 'center' });

  // Generate output
  const pdfArrayBuffer = doc.output('arraybuffer');
  const pdfBlob = doc.output('blob');

  const sanitizedComp = payload.company.business_name.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-');
  const dateStamp = new Date().toISOString().split('T')[0];
  const fileName = `Estado-de-Cuenta-${sanitizedComp}-${dateStamp}.pdf`;

  return { pdfBlob, pdfArrayBuffer, fileName };
}
