// API accepts Beijing local calendar date and minute. Round forward so a
// connection never relies on a service before our computed arrival.
export function serviceInstant(date,seconds) {
 if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isSafeInteger(seconds)||seconds<0||seconds>=172800)throw Error('INVALID_SERVICE_TIME')
 const start=Date.parse(date+'T00:00:00Z')
 if(!Number.isFinite(start)||new Date(start).toISOString().slice(0,10)!==date)throw Error('INVALID_SERVICE_DAY')
 const minute=Math.ceil(seconds/60),at=new Date(start+minute*60000)
 return {date:at.toISOString().slice(0,10),time:at.getUTCHours()+'-'+String(at.getUTCMinutes()).padStart(2,'0'),delay:minute*60-seconds}
}
