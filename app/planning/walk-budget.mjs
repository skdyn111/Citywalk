// One routing request per missing directed leg. This ceiling never raises
// the remaining allowance of the session, user, project or desktop grant.
export const QUICK_WALK_LIMIT=20

export function walkBudgetIssue(needed,remaining,scope='business',transport='walk'){
  if(needed<=remaining)return
  const label={business:'本次规划',session:'本次体验',user:'个人总额度',project:'本场总额度'}[scope]
  const action=transport==='walk'?'步行':transport==='transit'?'公交地铁及接驳':'骑行'
  const message=label+'的'+action+'核验次数不足。还需 '+needed+' 次，剩余 '+remaining+' 次。'
  return {code:'WALK_BUDGET',scope,needed,remaining,message}
}
