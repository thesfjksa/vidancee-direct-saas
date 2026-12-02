// Credit ledger timestamps follow the application's existing UTC convention.
const DAY=86400000, OFFSET=5*3600000;
const iso=ms=>new Date(ms).toISOString().slice(0,10);
function creditUsageRange(period='today',date=null,now=Date.now()){
  const today=iso(now+OFFSET);
  const end=Date.parse(today+'T00:00:00Z');
  let start=end, last=end;
  switch(period){
    case 'today': break;
    case 'week': start=end-6*DAY; break;
    case 'month': start=Date.parse(today.slice(0,7)+'-01T00:00:00Z'); break;
    case 'date':
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'') || date<'1000-01-02' || date>today) throw new RangeError('Choose a valid date on or before today.');
      start=Date.parse(date+'T00:00:00Z');
      if(!Number.isFinite(start)||iso(start)!==date) throw new RangeError('Choose a valid date.');
      last=start; break;
    default: throw new RangeError('Invalid credit usage period.');
  }
  const sqlTime=ms=>new Date(ms).toISOString().slice(0,19).replace('T',' ');
  return {start:iso(start),end:iso(last),today,fromUtc:sqlTime(start-OFFSET),toUtc:sqlTime(last+DAY-OFFSET)};
}
const units=value=>Math.round(Number(value||0)*10000);
const credits=value=>value/10000;
async function creditUsage(db,range){
  const [rows]=await db.execute(
    `SELECT DATE_FORMAT(DATE_ADD(created_at, INTERVAL 5 HOUR),'%Y-%m-%d') AS day,
       SUM(CASE WHEN type='generation_debit' AND amount<0 THEN -amount ELSE 0 END) AS deducted,
       SUM(CASE WHEN type='generation_refund' AND amount>0 THEN amount ELSE 0 END) AS refunded
     FROM credit_transactions
     WHERE created_at>=? AND created_at<? AND type IN ('generation_debit','generation_refund')
     GROUP BY day ORDER BY day`,[range.fromUtc,range.toUtc]);
  const byDay=new Map(rows.map(row=>[row.day,row]));
  const days=[];let deducted=0,refunded=0;
  for(let ms=Date.parse(range.start+'T00:00:00Z');ms<=Date.parse(range.end+'T00:00:00Z');ms+=DAY){
    const date=iso(ms),row=byDay.get(date)||{};
    const d=units(row.deducted),r=units(row.refunded);
    deducted+=d;refunded+=r;
    days.push({date,deducted:credits(d),refunded:credits(r),net:credits(d-r)});
  }
  return {ok:true,start:range.start,end:range.end,today:range.today,timezone:'Asia/Karachi',days,
    totals:{deducted:credits(deducted),refunded:credits(refunded),net:credits(deducted-refunded)}};
}
module.exports={creditUsageRange,creditUsage};
