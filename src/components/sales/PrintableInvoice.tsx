import { useEffect, useState } from 'react';
import { Invoice, InvoiceItem, SalesOrder } from '@/types/sales';
import { Button } from '@/components/ui/button';
import { ArrowLeft, Printer, Download } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { Capacitor } from '@capacitor/core';
import companyLogo from '../../../assets/icon.png';
import { supabase } from '@/integrations/supabase/client';
import { generateDotMatrixBlob, generatePlainTextInvoice, type VatPrintInfo } from '@/services/invoice-pdf.service';
import { loadVatPrintInfo } from '@/services/vat.service';
import { DEFAULT_BRANDING, loadInvoiceBranding, type InvoiceBranding } from '@/services/invoice-branding.service';

interface PrintableInvoiceProps {
  invoice: Invoice;
  salesOrder?: SalesOrder | null;
  onClose: () => void;
}

const PrintableInvoice = ({ invoice, salesOrder, onClose }: PrintableInvoiceProps) => {
  const { toast } = useToast();
  const [invoiceItems, setInvoiceItems] = useState<InvoiceItem[]>(invoice.items || []);
  const [isLoadingItems, setIsLoadingItems] = useState(false);
  const [customerAddress, setCustomerAddress] = useState<string>(invoice.customerAddress || '');
  // Set when this invoice is a tax invoice; every print below then becomes one.
  const [vat, setVat] = useState<VatPrintInfo | undefined>(undefined);
  // The company header from Invoice Header settings.
  const [brand, setBrand] = useState<InvoiceBranding>(DEFAULT_BRANDING);
  useEffect(() => {
    let alive = true;
    void loadInvoiceBranding().then((b) => { if (alive) setBrand(b); });
    return () => { alive = false; };
  }, []);
  const logoSrc = brand.logoUrl || companyLogo;

  useEffect(() => {
    let alive = true;
    loadVatPrintInfo(invoice.id)
      .then((v) => { if (alive) setVat(v); })
      .catch(() => { if (alive) setVat(undefined); });
    return () => { alive = false; };
  }, [invoice.id]);

  const money2 = (n: number) =>
    n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const esc = (t?: string) =>
    String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  useEffect(() => {
    let isMounted = true;

    const loadInvoiceItems = async () => {
      if (invoice.items && invoice.items.length > 0) {
        if (isMounted) {
          setInvoiceItems(invoice.items);
        }
        return;
      }

      setIsLoadingItems(true);
      const { data, error } = await supabase
        .from('invoice_items')
        .select('id, product_id, product_name, color, size, quantity, unit_price, total')
        .eq('invoice_id', invoice.id);

      if (!error && data && isMounted) {
        setInvoiceItems(data.map((item) => ({
          id: item.id,
          productId: item.product_id || '',
          productName: item.product_name,
          color: item.color,
          size: item.size,
          quantity: item.quantity,
          unitPrice: Number(item.unit_price),
          total: Number(item.total)
        })));
      } else if (isMounted && salesOrder?.items?.length) {
        setInvoiceItems(salesOrder.items.map((item) => ({
          id: item.id,
          productId: item.productId,
          productName: item.productName,
          color: item.color,
          size: item.size,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          total: item.total
        })));
      }

      if (isMounted) {
        setIsLoadingItems(false);
      }
    };

    loadInvoiceItems();
    return () => {
      isMounted = false;
    };
  }, [invoice.id, invoice.items, salesOrder?.items]);

  useEffect(() => {
    if (invoice.customerAddress || !invoice.customerId) return;
    supabase.from('customers').select('address').eq('id', invoice.customerId).single()
      .then(({ data }) => { if (data?.address) setCustomerAddress(data.address); });
  }, [invoice.customerId, invoice.customerAddress]);

  const handlePrint = () => {
    window.print();
  };

  const handleDownloadPDF = async () => {
    try {
      // On native (Android/iOS): generate PDF, save to cache, share via system share sheet
      if (Capacitor.getPlatform() !== 'web') {
        const printableContent = document.querySelector('.print-container') as HTMLElement | null;
        if (!printableContent) throw new Error('Printable content not found');

        // Lazy-load PDF deps only when needed
        const [jspdfModule, html2canvas] = await Promise.all([
          import(/* @vite-ignore */ 'jspdf'),
          import(/* @vite-ignore */ 'html2canvas').then(m => (m as any).default ? (m as any).default : (m as any))
        ]);
        const JsPDF: any = (jspdfModule as any).default || (jspdfModule as any).jsPDF;

        // Render element to image and paginate to PDF (mobile-friendly and memory-safe)
        const canvas = await (html2canvas as any)(printableContent, {
          scale: 2,
          useCORS: true,
          allowTaint: true,
          logging: false,
          backgroundColor: '#ffffff'
        });

        const imgData = canvas.toDataURL('image/jpeg', 0.95);
        const pdf = new JsPDF('p', 'mm', 'a4');
        const pageWidth = pdf.internal.pageSize.getWidth();
        const pageHeight = pdf.internal.pageSize.getHeight();
        const imgWidth = pageWidth;
        const imgHeight = (canvas.height * imgWidth) / canvas.width;

        let heightLeft = imgHeight;
        let position = 0;

        pdf.addImage(imgData, 'JPEG', 0, position, imgWidth, imgHeight, undefined, 'FAST');
        heightLeft -= pageHeight;

        while (heightLeft > 0) {
          position = heightLeft - imgHeight;
          pdf.addPage();
          pdf.addImage(imgData, 'JPEG', 0, position, imgWidth, imgHeight, undefined, 'FAST');
          heightLeft -= pageHeight;
        }

        const dataUri = pdf.output('datauristring') as string;
        const base64 = dataUri.split(',')[1];
        const filename = `invoice-${invoice.invoiceNumber || invoice.id}.pdf`;

        // Dynamically import Capacitor plugins only on native to avoid Vite resolution in web
        const { Filesystem, Directory } = await import(/* @vite-ignore */ '@capacitor/filesystem');
        const { Share } = await import(/* @vite-ignore */ '@capacitor/share');

        const writeResult = await Filesystem.writeFile({
          path: filename,
          data: base64,
          directory: Directory.Cache,
        });

        await Share.share({
          title: `${vat ? 'Tax Invoice' : 'Invoice'} ${vat?.number ?? invoice.invoiceNumber}`,
          text: `Invoice ${invoice.invoiceNumber} for ${invoice.customerName}`,
          files: [writeResult.uri],
          dialogTitle: 'Share Invoice PDF',
        });

        toast({ title: 'Shared', description: 'Invoice PDF ready to share.' });
        return;
      }

      // Create a new window for PDF generation
      const printWindow = window.open('', '_blank');
      if (!printWindow) {
        throw new Error('Popup blocked. Please allow popups for PDF download.');
      }

      // Get the printable content
      const printableContent = document.querySelector('.print-container');
      if (!printableContent) {
        throw new Error('Printable content not found');
      }

      // Create HTML content for PDF
      const htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <title>${vat ? 'Tax Invoice ' + esc(vat.number) : 'Invoice ' + invoice.invoiceNumber}</title>
          <style>
            * { box-sizing: border-box; }
            body {
              margin: 0;
              padding: 0;
              font-family: Arial, sans-serif;
              -webkit-font-smoothing: antialiased;
              font-size: 12px;
              line-height: 1.4;
              color: #333;
              background: #ffffff;
              display: flex;
              justify-content: center;
              align-items: flex-start;
            }
            .invoice-container { 
              width: 210mm; 
              min-height: 297mm;
              margin: 0 auto; 
              background: white;
              padding: 10mm 12mm;
            }
            .header { 
              display: flex;
              align-items: flex-start;
              justify-content: space-between;
              gap: 12px;
              border-bottom: 2px solid #333; 
              padding-bottom: 6mm; 
              margin-bottom: 6mm; 
            }
            .header-left {
              display: flex;
              align-items: center;
              gap: 12px;
            }
            .header-right {
              text-align: right;
              display: flex;
              flex-direction: column;
              gap: 4px;
              font-size: 11px;
              color: #555;
            }
            .company-logo {
              height: 80px;
              object-fit: contain;
            }
            .company-details {
              line-height: 1.3;
            }
            .company-name { 
              font-size: 22px; 
              font-weight: bold; 
              margin-bottom: 4px; 
            }
            .invoice-details { 
              display: flex; 
              justify-content: space-between; 
              margin-bottom: 15px; 
            }
            .invoice-details > div { 
              flex: 1; 
            }
            .items-table { 
              width: 100%; 
              border-collapse: collapse; 
              margin-bottom: 15px; 
            }
            .items-table th, .items-table td {
              border: 1px solid #333;
              padding: 2px 5px;
              text-align: left;
            }
            .items-table th { 
              background-color: #f0f0f0; 
              font-weight: bold; 
            }
            .items-table td:nth-child(4), 
            .items-table td:nth-child(5), 
            .items-table td:nth-child(6) { 
              text-align: right; 
            }
            .totals { 
              text-align: right; 
              margin-bottom: 15px; 
            }
            .totals-table { 
              margin-left: auto; 
              width: 300px; 
            }
            .totals-table td { 
              padding: 5px 10px; 
              border: none; 
            }
            .total-row { 
              font-weight: bold; 
              font-size: 14px; 
              border-top: 1px solid #333; 
            }
            .signature-section { 
              border-top: 1px solid #333; 
              padding-top: 20px; 
              text-align: right; 
            }
            .signature-image { 
              max-width: 200px; 
              max-height: 60px; 
              border-bottom: 1px solid #333; 
            }
            .footer { 
              margin-top: 20px; 
              font-size: 10px; 
              color: #666; 
            }
          </style>
        </head>
        <body>
          <div class="invoice-container">
            <div class="header">
              <div class="header-left">
                <img src="${logoSrc}" alt="Logo" class="company-logo" />
                <div class="company-details">
                  ${vat ? `
                  <div class="company-name">${esc(vat.supplier.name)}</div>
                  <div>${esc((vat.supplier.address || '').replace(/\s*\n\s*/g, ', '))}</div>
                  <div><strong>VAT Reg. No:</strong> ${esc(vat.supplier.vatNo)}${vat.supplier.tin ? ` &nbsp; <strong>TIN:</strong> ${esc(vat.supplier.tin)}` : ''}${vat.supplier.brn ? ` &nbsp; <strong>BRN:</strong> ${esc(vat.supplier.brn)}` : ''}</div>
                  ` : `
                  <div class="company-name">${esc(brand.companyName)}</div>
                  ${brand.address ? `<div>${esc(brand.address).replace(/\n/g, ', ')}</div>` : ''}
                  `}
                </div>
              </div>
              <div class="header-right">
                ${vat ? '' : `
                ${brand.phone ? `<div>Phone: ${esc(brand.phone)}</div>` : ''}
                ${brand.email ? `<div>Email: ${esc(brand.email)}</div>` : ''}
                ${brand.website ? `<div>Website: ${esc(brand.website)}</div>` : ''}
                `}
              </div>
            </div>
            
            <div class="invoice-details">
              <div>
                <h2 style="margin: 0 0 15px 0; font-size: 18px;">${vat ? 'TAX INVOICE' : 'INVOICE'}</h2>
                ${vat
                  ? `<div><strong>Tax Invoice No:</strong> ${esc(vat.number)}</div><div><strong>Our Ref:</strong> ${invoice.invoiceNumber}</div>`
                  : `<div><strong>Invoice Number:</strong> ${invoice.invoiceNumber}</div>`}
                <div><strong>Date:</strong> ${invoice.createdAt.toLocaleDateString()}</div>
                ${invoice.salesOrderId ? `<div><strong>Sales Order:</strong> ${invoice.salesOrderId}</div>` : ''}
                <div><strong>Agency:</strong> ${invoice.agencyName}</div>
              </div>
              <div>
                <h3 style="margin: 0 0 10px 0; font-size: 14px;">Bill To:</h3>
                ${vat ? `
                <div><strong>${esc(vat.customer.name)}</strong></div>
                ${vat.customer.address ? `<div style="color:#666">${esc(vat.customer.address).replace(/\n/g, '<br>')}</div>` : ''}
                <div><strong>VAT Reg. No:</strong> ${esc(vat.customer.vatNo)}</div>
                ${vat.customer.brn ? `<div><strong>BRN:</strong> ${esc(vat.customer.brn)}</div>` : ''}
                ` : `
                <div><strong>${invoice.customerName}</strong></div>
                ${customerAddress ? `<div style="color:#666">${customerAddress}</div>` : ''}
                `}
              </div>
            </div>
            
            <table class="items-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Product</th>
                  <th>Color/Size</th>
                  <th>Unit Price</th>
                  <th>Quantity</th>
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                ${invoiceItems.map((item, index) => `
                  <tr>
                    <td>${index + 1}</td>
                    <td>${item.productName}</td>
                    <td>${item.color}, ${item.size}</td>
                    <td>LKR ${item.unitPrice.toLocaleString()}</td>
                    <td>${item.quantity}</td>
                    <td>LKR ${item.total.toLocaleString()}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
            
            <div class="footer" style="margin-bottom:6px">
              <div>Generated: ${new Date().toLocaleString('en-LK', { timeZone: 'Asia/Colombo' })}</div>
              <div>GPS: ${invoice.gpsCoordinates.latitude.toFixed(6)}, ${invoice.gpsCoordinates.longitude.toFixed(6)}</div>
              ${salesOrder ? `<div>Order Date: ${salesOrder.createdAt.toLocaleString('en-LK', { timeZone: 'Asia/Colombo' })}</div>` : ''}
            </div>
            <div style="display:flex;justify-content:flex-end;margin-bottom:15px">
              <table class="totals-table">
                <tr>
                  <td>Subtotal:</td>
                  <td>LKR ${invoice.subtotal.toLocaleString()}</td>
                </tr>
                ${invoice.discountAmount > 0 ? `<tr style="color: green;"><td>Discount:</td><td>-LKR ${invoice.discountAmount.toLocaleString()}</td></tr>` : ''}
                ${vat ? `
                <tr><td>Value excl. VAT:</td><td>LKR ${money2(vat.taxable)}</td></tr>
                <tr><td>VAT @ ${vat.rate}%:</td><td>LKR ${money2(vat.vatAmount)}</td></tr>
                ` : ''}
                <tr class="total-row">
                  <td>${vat ? 'Total incl. VAT:' : 'Total Amount:'}</td>
                  <td>LKR ${invoice.total.toLocaleString()}</td>
                </tr>
              </table>
            </div>
            ${vat?.footerNote ? `<div style="font-size:11px;margin-bottom:10px">${esc(vat.footerNote)}</div>` : ''}

            <div style="display:flex;justify-content:space-between;margin-top:24px;padding-top:16px;border-top:1px solid #ddd">
              <div style="width:42%">
                <div style="font-size:10px;color:#555;margin-bottom:40px">Customer Signature</div>
                <div style="border-bottom:1px dotted #333;width:100%;margin-bottom:4px"></div>
                <div style="font-size:9px;color:#aaa;letter-spacing:1px">.......................................................................</div>
                <div style="font-size:10px;color:#555;margin-top:6px">Name: .......................................</div>
                <div style="font-size:10px;color:#555;margin-top:4px">Date: &nbsp;.......................................</div>
              </div>
              <div style="width:42%;text-align:right">
                <div style="font-size:10px;color:#555;margin-bottom:40px">Authorized Signature</div>
                <div style="border-bottom:1px dotted #333;width:100%;margin-bottom:4px"></div>
                <div style="font-size:9px;color:#aaa;letter-spacing:1px">.......................................................................</div>
                <div style="font-size:10px;color:#555;margin-top:6px">${invoice.agencyName}</div>
              </div>
            </div>
          </div>
        </body>
        </html>
      `;

      // Write content to the new window
      printWindow.document.write(htmlContent);
      printWindow.document.close();

      // Wait for content to load, then trigger print dialog
      printWindow.onload = () => {
        setTimeout(() => {
          printWindow.print();
          printWindow.close();
        }, 500);
      };

      toast({
        title: 'PDF Download Initiated',
        description: 'Invoice PDF will be downloaded shortly',
      });

    } catch (error) {
      console.error('Error generating PDF:', error);
      if (Capacitor.getPlatform() !== 'web') {
        // Fallback to system print dialog on native
        try {
          window.print();
          toast({ title: 'Fallback Print', description: 'Use Save/Share as PDF from system dialog.' });
          return;
        } catch {}
      }
      toast({
        title: 'PDF Download Failed',
        description: error instanceof Error ? error.message : 'Failed to generate PDF',
        variant: 'destructive',
      });
    }
  };

  const handleDotMatrixPDF = async () => {
    try {
      const data = {
        vat,
        branding: brand,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber || invoice.id,
        salesOrderId: invoice.salesOrderId,
        customerName: invoice.customerName,
        customerAddress: customerAddress || undefined,
        agencyName: invoice.agencyName,
        date: invoice.createdAt.toLocaleDateString('en-LK'),
        items: invoiceItems.map(i => ({
          productName: i.productName,
          color: i.color,
          size: i.size,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          total: i.total,
        })),
        subtotal: invoice.subtotal,
        discountAmount: invoice.discountAmount,
        total: invoice.total,
        gpsLat: invoice.gpsCoordinates?.latitude,
        gpsLng: invoice.gpsCoordinates?.longitude,
      };

      toast({ title: 'Generating dot-matrix PDF...', description: 'Please wait.' });
      const blob = await generateDotMatrixBlob(data);
      if (!blob) throw new Error('PDF generation failed');

      const filename = `invoice-${invoice.invoiceNumber || invoice.id}-dotmatrix.pdf`;

      if (Capacitor.getPlatform() !== 'web') {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve((reader.result as string).split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        const { Filesystem, Directory } = await import(/* @vite-ignore */ '@capacitor/filesystem');
        const { Share } = await import(/* @vite-ignore */ '@capacitor/share');
        const writeResult = await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Cache });
        await Share.share({ title: `Dot-Matrix Invoice ${invoice.invoiceNumber}`, files: [writeResult.uri], dialogTitle: 'Print / Share Invoice' });
        toast({ title: 'Ready', description: 'Send to RAWBT or share as needed.' });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        toast({ title: 'Downloaded', description: 'Dot-matrix PDF saved.' });
      }
    } catch (error) {
      console.error('Dot-matrix PDF error:', error);
      toast({ title: 'Failed', description: error instanceof Error ? error.message : 'Could not generate PDF', variant: 'destructive' });
    }
  };

  const handlePlainTextPrint = async () => {
    try {
      const textData = {
        vat,
        branding: brand,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber || invoice.id,
        salesOrderId: invoice.salesOrderId,
        customerName: invoice.customerName,
        customerAddress: customerAddress || undefined,
        agencyName: invoice.agencyName,
        date: invoice.createdAt.toLocaleDateString('en-LK'),
        items: invoiceItems.map(i => ({
          productName: i.productName,
          color: i.color,
          size: i.size,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          total: i.total,
        })),
        subtotal: invoice.subtotal,
        discountAmount: invoice.discountAmount,
        total: invoice.total,
        gpsLat: invoice.gpsCoordinates?.latitude,
        gpsLng: invoice.gpsCoordinates?.longitude,
      };

      const text = generatePlainTextInvoice(textData);

      if (Capacitor.getPlatform() !== 'web') {
        const { Filesystem, Directory, Encoding } = await import(/* @vite-ignore */ '@capacitor/filesystem');
        const { Share } = await import(/* @vite-ignore */ '@capacitor/share');
        const filename = `invoice-${invoice.invoiceNumber || invoice.id}.txt`;
        // Write as UTF-8 text (not base64) so the file bytes are pure ASCII
        const writeResult = await Filesystem.writeFile({
          path: filename,
          data: text,
          directory: Directory.Cache,
          encoding: Encoding.UTF8,
        });
        // Open Android share sheet — user picks RAWBT, Files, or any text app
        await Share.share({
          files: [writeResult.uri],
          dialogTitle: 'Open invoice to print',
        });
      } else {
        // Web: download as plain .txt so user can open in any editor / print
        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `invoice-${invoice.invoiceNumber || invoice.id}.txt`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        toast({ title: 'Downloaded', description: 'Plain text invoice saved.' });
      }
    } catch (error) {
      console.error('Plain text print error:', error);
      toast({
        title: 'Failed',
        description: error instanceof Error ? error.message : 'Could not copy invoice text',
        variant: 'destructive',
      });
    }
  };

  useEffect(() => {
    // Enhanced print styles to hide everything except the printable content
    const printStyles = `
      @media print {
        /* Hide everything by default */
        body * { 
          visibility: hidden !important; 
        }
        
        /* Show only the printable container and its children */
        .print-container, .print-container * { 
          visibility: visible !important; 
        }
        
        /* Hide non-print elements */
        .no-print, .no-print * { 
          display: none !important; 
          visibility: hidden !important;
        }
        
        /* Show print-only elements */
        .print-only { 
          display: block !important; 
          visibility: visible !important;
        }
        
        /* Reset body and page styles for printing */
        body { 
          margin: 0 !important; 
          padding: 0 !important; 
          background: white !important;
          font-size: 12pt !important;
        }
        
        /* Position the printable container properly */
        .print-container { 
          position: relative !important;
          width: 210mm !important;
          min-height: 297mm !important;
          box-shadow: none !important;
          border: none !important;
          margin: 0 auto !important;
          padding: 10mm 12mm !important;
          background: white !important;
          page-break-inside: avoid;
        }
        
        /* Hide any navigation, sidebars, headers */
        nav, header, aside, .sidebar, .menu, .navigation {
          display: none !important;
          visibility: hidden !important;
        }
        
        /* Ensure table formatting is preserved */
        table {
          border-collapse: collapse !important;
          width: 100% !important;
        }
        
        th, td {
          border: 1px solid #000 !important;
          padding: 2px 5px !important;
          text-align: left !important;
        }
        
        th {
          background-color: #f0f0f0 !important;
          font-weight: bold !important;
        }
      }
      
      @media screen {
        .print-only { 
          display: none; 
        }
      }
    `;
    
    const styleSheet = document.createElement("style");
    styleSheet.innerText = printStyles;
    document.head.appendChild(styleSheet);
    
    return () => {
      if (document.head.contains(styleSheet)) {
        document.head.removeChild(styleSheet);
      }
    };
  }, []);

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Print Controls - Hidden during print */}
      <div className="no-print bg-white border-b px-6 py-4 flex justify-between items-center">
        <Button variant="ghost" onClick={onClose}>
          <ArrowLeft className="h-4 w-4 mr-2" />
          Back
        </Button>
        <div className="flex gap-2">
          <Button onClick={handleDownloadPDF} variant="outline" className="border-green-600 text-green-600 hover:bg-green-50">
            <Download className="h-4 w-4 mr-2" />
            {Capacitor.getPlatform() !== 'web' ? 'Share/Save PDF' : 'Download PDF'}
          </Button>
          <Button onClick={handlePlainTextPrint} variant="outline" className="border-purple-600 text-purple-600 hover:bg-purple-50">
            <Printer className="h-4 w-4 mr-2" />
            Print (Dot Matrix)
          </Button>
          <Button onClick={handlePrint} className="bg-blue-600 hover:bg-blue-700">
            <Printer className="h-4 w-4 mr-2" />
            Print Invoice
          </Button>
        </div>
      </div>

      {/* Printable Invoice */}
      <div
        className="print-container mx-auto bg-white shadow-lg w-[210mm] max-w-full"
        style={{ width: '210mm', minHeight: '297mm', padding: '10mm 12mm' }}
      >
        {/* Company Header */}
        <div className="border-b pb-3 mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img src={logoSrc} alt="Logo" className="h-12 w-auto" />
            {vat ? (
              <div className="leading-tight">
                <h1 className="text-2xl font-bold text-gray-800">{vat.supplier.name}</h1>
                {vat.supplier.address && (
                  <p className="text-gray-600 text-sm">{vat.supplier.address.replace(/\s*\n\s*/g, ', ')}</p>
                )}
                <p className="text-gray-700 text-sm">
                  <span className="font-semibold">VAT Reg. No:</span> {vat.supplier.vatNo}
                  {vat.supplier.tin && <> · <span className="font-semibold">TIN:</span> {vat.supplier.tin}</>}
                  {vat.supplier.brn && <> · <span className="font-semibold">BRN:</span> {vat.supplier.brn}</>}
                </p>
              </div>
            ) : (
              <div className="leading-tight">
                <h1 className="text-2xl font-bold text-gray-800">{brand.companyName}</h1>
                {brand.address && (
                  <p className="text-gray-600 text-sm">{brand.address.replace(/\s*\n\s*/g, ', ')}</p>
                )}
              </div>
            )}
          </div>
          {!vat && (
            <div className="text-gray-600 text-sm space-y-1 text-right leading-tight">
              {brand.phone && <p>Phone: {brand.phone}</p>}
              {brand.email && <p>Email: {brand.email}</p>}
              {brand.website && <p>Website: {brand.website}</p>}
            </div>
          )}
        </div>

        {/* Invoice Header */}
        <div className="grid grid-cols-2 gap-6 mb-6">
          <div>
            <h2 className="text-2xl font-bold text-gray-800 mb-4">{vat ? 'TAX INVOICE' : 'INVOICE'}</h2>
            <div className="space-y-2">
              {vat ? (
                <>
                  <p><span className="font-semibold">Tax Invoice No:</span> {vat.number}</p>
                  <p><span className="font-semibold">Our Ref:</span> {invoice.invoiceNumber}</p>
                </>
              ) : (
                <p><span className="font-semibold">Invoice Number:</span> {invoice.invoiceNumber}</p>
              )}
              <p><span className="font-semibold">Date:</span> {invoice.createdAt.toLocaleDateString()}</p>
              {invoice.salesOrderId && (
                <p><span className="font-semibold">Sales Order:</span> {invoice.salesOrderId}</p>
              )}
              <p><span className="font-semibold">Agency:</span> {invoice.agencyName}</p>
            </div>
          </div>
          <div>
            <h3 className="text-lg font-semibold text-gray-800 mb-2">Bill To:</h3>
            {vat ? (
              <div className="space-y-1">
                <p className="font-semibold">{vat.customer.name}</p>
                {vat.customer.address && (
                  <p className="text-gray-600 whitespace-pre-line">{vat.customer.address}</p>
                )}
                <p><span className="font-semibold">VAT Reg. No:</span> {vat.customer.vatNo}</p>
                {vat.customer.brn && <p><span className="font-semibold">BRN:</span> {vat.customer.brn}</p>}
              </div>
            ) : (
              <div className="space-y-1">
                <p className="font-semibold">{invoice.customerName}</p>
                {customerAddress && <p className="text-gray-600">{customerAddress}</p>}
              </div>
            )}
          </div>
        </div>

        {/* Items Table - Ensure all product details are visible */}
        <div className="mb-6">
          <table className="w-full border-collapse border border-gray-300">
            <thead>
              <tr className="bg-gray-100">
                <th className="border border-gray-300 px-4 py-2 text-left">#</th>
                <th className="border border-gray-300 px-4 py-2 text-left">Product</th>
                <th className="border border-gray-300 px-4 py-2 text-left">Color/Size</th>
                <th className="border border-gray-300 px-4 py-2 text-right">Unit Price</th>
                <th className="border border-gray-300 px-4 py-2 text-right">Quantity</th>
                <th className="border border-gray-300 px-4 py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {invoiceItems.map((item, index) => (
                <tr key={item.id}>
                  <td className="border border-gray-300 px-4 py-2">{index + 1}</td>
                  <td className="border border-gray-300 px-4 py-2">{item.productName}</td>
                  <td className="border border-gray-300 px-4 py-2">{item.color}, {item.size}</td>
                  <td className="border border-gray-300 px-4 py-2 text-right">LKR {item.unitPrice.toLocaleString()}</td>
                  <td className="border border-gray-300 px-4 py-2 text-right">{item.quantity}</td>
                  <td className="border border-gray-300 px-4 py-2 text-right">LKR {item.total.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {isLoadingItems && invoiceItems.length === 0 && (
            <div className="text-xs text-gray-500 mt-2">Loading line items...</div>
          )}
        </div>

        {/* Footer left-aligned below table */}
        <div className="text-xs text-gray-500 mb-2">
          <p>Generated: {new Date().toLocaleString('en-LK', { timeZone: 'Asia/Colombo' })}</p>
          <p>GPS: {invoice.gpsCoordinates.latitude.toFixed(6)}, {invoice.gpsCoordinates.longitude.toFixed(6)}</p>
          {salesOrder && (
            <p>Order Date: {salesOrder.createdAt.toLocaleString('en-LK', { timeZone: 'Asia/Colombo' })}</p>
          )}
        </div>

        {/* Totals right-aligned */}
        <div className="flex justify-end mb-6">
          <div className="w-80">
            <div className="space-y-2">
              <div className="flex justify-between py-1">
                <span>Subtotal:</span>
                <span>LKR {invoice.subtotal.toLocaleString()}</span>
              </div>
              {invoice.discountAmount > 0 && (
                <div className="flex justify-between py-1 text-green-600">
                  <span>Discount:</span>
                  <span>-LKR {invoice.discountAmount.toLocaleString()}</span>
                </div>
              )}
              {vat && (
                <>
                  <div className="flex justify-between py-1">
                    <span>Value excl. VAT:</span>
                    <span>LKR {money2(vat.taxable)}</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span>VAT @ {vat.rate}%:</span>
                    <span>LKR {money2(vat.vatAmount)}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between py-2 text-lg font-bold border-t border-gray-300">
                <span>{vat ? 'Total incl. VAT:' : 'Total Amount:'}</span>
                <span>LKR {invoice.total.toLocaleString()}</span>
              </div>
            </div>
          </div>
        </div>
        {vat?.footerNote && <p className="text-xs text-gray-600 mb-4">{vat.footerNote}</p>}

        {/* Signature block */}
        <div className="flex justify-between mt-6 pt-4 border-t border-gray-200">
          <div className="w-5/12">
            <p className="text-xs text-gray-500 mb-10">Customer Signature</p>
            <div className="border-b border-dotted border-gray-500 w-full mb-1"></div>
            <p className="text-xs text-gray-300 tracking-widest">.........................................................................</p>
            <p className="text-xs text-gray-500 mt-2">Name: .......................................</p>
            <p className="text-xs text-gray-500 mt-1">Date: &nbsp;.......................................</p>
          </div>
          <div className="w-5/12 text-right">
            <p className="text-xs text-gray-500 mb-10">Authorized Signature</p>
            <div className="border-b border-dotted border-gray-500 w-full mb-1"></div>
            <p className="text-xs text-gray-300 tracking-widest">.........................................................................</p>
            <p className="text-xs text-gray-500 mt-2">{invoice.agencyName}</p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PrintableInvoice;
