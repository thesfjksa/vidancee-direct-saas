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
const spendFields=(alias='')=>`SUM(CASE WHEN ${alias}type='generation_debit' AND ${alias}amount<0 THEN -${alias}amount ELSE 0 END) AS deducted,
       SUM(CASE WHEN ${alias}type='generation_refund' AND ${alias}amount>0 THEN ${alias}amount ELSE 0 END) AS refunded`;
const summarizeSpend=row=>{
  const d=units(row.deducted),r=units(row.refunded);
  return {deducted:credits(d),refunded:credits(r),net:credits(d-r)};
};
async function usageBreakdowns(db,range){
  const bounds=[range.fromUtc,range.toUtc];
  const [users]=await db.execute(
    `SELECT spending.userId,spending.email,spending.deducted,spending.refunded
     FROM (
       SELECT u.id AS userId,u.email,${spendFields('t.')}
       FROM credit_transactions t JOIN users u ON u.id=t.user_id
       WHERE t.created_at>=? AND t.created_at<? AND t.type IN ('generation_debit','generation_refund')
       GROUP BY u.id,u.email
     ) AS spending
     WHERE spending.deducted-spending.refunded>0
     ORDER BY spending.deducted-spending.refunded DESC,spending.userId ASC LIMIT 3`,bounds);
  // Count each generation once, by submission date, independently of ledger
  // posting dates. LEFT JOIN preserves spend whose generation was deleted.
  const [rows]=await db.execute(
    `SELECT provider,model,mediaType,SUM(generations) AS generations,
       SUM(completed) AS completed,SUM(deducted) AS deducted,SUM(refunded) AS refunded
     FROM (
       SELECT g.provider,g.model,g.media_type AS mediaType,COUNT(*) AS generations,
         SUM(CASE WHEN g.status='completed' THEN 1 ELSE 0 END) AS completed,
         0 AS deducted,0 AS refunded
       FROM generations g WHERE g.created_at>=? AND g.created_at<?
       GROUP BY g.provider,g.model,g.media_type
       UNION ALL
       SELECT COALESCE(g.provider,t.generation_provider) AS provider,
         COALESCE(g.model,t.generation_model) AS model,
         COALESCE(g.media_type,t.generation_media_type) AS mediaType,0 AS generations,0 AS completed,
         ${spendFields('t.')}
       FROM credit_transactions t LEFT JOIN generations g ON g.id=t.generation_id
       WHERE t.created_at>=? AND t.created_at<? AND t.type IN ('generation_debit','generation_refund')
       GROUP BY COALESCE(g.provider,t.generation_provider),COALESCE(g.model,t.generation_model),COALESCE(g.media_type,t.generation_media_type)
     ) AS usage_rows GROUP BY provider,model,mediaType
     ORDER BY SUM(generations) DESC, SUM(deducted) DESC,provider,model,mediaType`,[...bounds,...bounds]);
  const models=rows.map(row=>({provider:row.provider,model:row.model,mediaType:row.mediaType,
    generations:Number(row.generations||0),completed:Number(row.completed||0),...summarizeSpend(row)}));
  const grouped=new Map();
  for(const row of models){
    const p=grouped.get(row.provider)||{provider:row.provider,generations:0,completed:0,deducted:0,refunded:0};
    p.generations+=row.generations;p.completed+=row.completed;
    p.deducted+=units(row.deducted);p.refunded+=units(row.refunded);
    grouped.set(row.provider,p);
  }
  const providers=[...grouped.values()].map(p=>({...p,deducted:credits(p.deducted),refunded:credits(p.refunded),net:credits(p.deducted-p.refunded)}))
    .sort((a,b)=>b.generations-a.generations||b.net-a.net||String(a.provider).localeCompare(String(b.provider)));
  return {topUsers:users.map(row=>({userId:String(row.userId),email:row.email,...summarizeSpend(row)})),models,providers};
}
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
  // A breakdown failure must not blank the independently calculated ledger.
  let breakdowns;
  try { breakdowns=await usageBreakdowns(db,range); }
  catch(error){
    console.error('Admin credit usage breakdown failed:',error.message);
    breakdowns={topUsers:[],models:[],providers:[],breakdownError:true};
  }
  return {ok:true,start:range.start,end:range.end,today:range.today,timezone:'Asia/Karachi',days,...breakdowns,
    totals:{deducted:credits(deducted),refunded:credits(refunded),net:credits(deducted-refunded)}};
}
module.exports={creditUsageRange,creditUsage};
