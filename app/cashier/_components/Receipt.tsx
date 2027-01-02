"use client";

export type ReceiptData = {
  billNo: string;
  date: Date;
  items: { name: string; qty: number; price: number }[];
  payment: string; // e.g. "Paid in cash"
};

const money = (n: number) =>
  n.toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function Receipt({ data }: { data: ReceiptData }) {
  const total = data.items.reduce((sum, i) => sum + i.qty * i.price, 0);

  // Built from the sale time in Nairobi, e.g. SH-20270102-114747
  const serial =
    "SH-" +
    data.date
      .toLocaleString("sv-SE", { timeZone: "Africa/Nairobi" })
      .replace(/[-:]/g, "")
      .replace(" ", "-");

  return (
    <>
      <button
        type="button"
        id="print-btn"
        className="w-full mt-2 mb-3 py-3 rounded-xl border border-gray-300 font-bold"
        onClick={() => window.print()}>
        Print receipt
      </button>
      <div id="receipt">
        <h2>SEASONS HOTEL</h2>
        <hr />
        <p>Serial: {serial}</p>
        <p>Bill no: {data.billNo}</p>
        <p>{data.date.toLocaleString("en-KE", { timeZone: "Africa/Nairobi" })}</p>
        <hr />
        <table>
          <tbody>
            {data.items.map((i, n) => (
              <tr key={n}>
                <td>
                  {i.qty} x {i.name}
                </td>
                <td className="right">{money(i.qty * i.price)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <hr />
        <p className="total">
          <span>TOTAL (KES)</span>
          <span>{money(total)}</span>
        </p>
        <p>{data.payment}</p>
        <hr />
        <p className="center">Thank you, karibu tena</p>
      </div>


      <style>{`
        #receipt { width: 72mm; padding: 2mm; background: #fff; color: #000;
          font: 12px/1.4 'Courier New', monospace; }
        #receipt h2 { margin: 0 0 4px; padding: 6px 0; text-align: center;
          font-size: 18px; letter-spacing: 1px;
          border-top: 4px double #000; border-bottom: 4px double #000; }
        #receipt p { margin: 2px 0; }
        #receipt hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
        #receipt table { width: 100%; border-collapse: collapse; }
        #receipt td { vertical-align: top; padding: 5px 0;
          font-size: 15px; font-weight: bold; }
        #receipt .center { text-align: center; }
        #receipt .right { text-align: right; white-space: nowrap; }
        #receipt .total { display: flex; justify-content: space-between;
          font-size: 15px; font-weight: bold;
          background: #ddd; padding: 6px 4px;
          -webkit-print-color-adjust: exact; print-color-adjust: exact; }

        @media print {
          @page { size: 80mm auto; margin: 0; }
          body * { visibility: hidden; }
          #receipt, #receipt * { visibility: visible; }
          #receipt { position: absolute; left: 0; top: 0; }
          #print-btn { display: none; }
        }
      `}</style>
    </>
  );
}