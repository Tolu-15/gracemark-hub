import { NextRequest, NextResponse } from "next/server";
import { requireApiActor } from "@/lib/apiAuth";
import { isCardIssuer } from "@/lib/scratchCards";
import { fetchAll } from "@/lib/fetchAll";

export async function GET(req: NextRequest) {
  const auth = await requireApiActor(req, ["admin"]);
  if ("response" in auth) return auth.response;
  const { service } = auth.actor;
  const rows = await fetchAll((from, to) => service.from("duplicate_card_payments").select("*")
    .order("created_at", { ascending: false }).order("id").range(from, to));
  return NextResponse.json({rows:rows.map(row => ({ ...row, source:"card", canResolve:isCardIssuer(auth.actor) }))});
}
export async function POST(req: NextRequest) {
  const auth = await requireApiActor(req, ["admin"]);
  if ("response" in auth) return auth.response;
  const b=await req.json().catch(()=>null);
  const note=String(b?.message||"").trim();
  if (!note || note.length>2000 || !["refund","credit"].includes(b?.kind)) return NextResponse.json({error:"Choose a resolution and enter the receipt or credit details."},{status:400});
  const {service,dbUserId}=auth.actor;
  if(b.source==="fee"){
    if(typeof b.amount!=="number" || !Number.isFinite(b.amount) || b.amount<=0)
      return NextResponse.json({error:"Invalid resolution amount."},{status:400});
    const {data}=await service.from("fee_allocations").select("excess").eq("transaction_id",b.id).maybeSingle();
    if(!data || Number(data.excess)!==b.amount) return NextResponse.json({error:"Refresh the payment balance."},{status:409});
    const {error}=await service.from("fee_payment_resolutions").insert({transaction_id:b.id,amount:b.amount,kind:b.kind,note,recorded_by:dbUserId});
    return error?NextResponse.json({error:"Check the existing refund history before resolving this amount."},{status:409}):NextResponse.json({ok:true,message:"Resolution recorded."});
  }
  if (!isCardIssuer(auth.actor)) return NextResponse.json({error:"Finance authorisation required."},{status:403});
  const {data:p}=await service.from("scratch_card_purchases").select("amount,refunded_amount").eq("id",b.id).eq("status","duplicate").maybeSingle();
  if (!p || Number(p.refunded_amount)>=Number(p.amount) || (b.kind==="credit" && Number(p.refunded_amount)>0))
    return NextResponse.json({error:"Check the refund already recorded for this payment."},{status:409});
  const saved=await service.from("scratch_card_purchases").update({resolution:b.kind,resolution_note:note,resolved_at:new Date().toISOString(),resolved_by:dbUserId,
    refunded_amount:b.kind==="refund"?p.amount:0}).eq("id",b.id).eq("status","duplicate").is("resolution",null).eq("refunded_amount",p.refunded_amount).select("id").maybeSingle();
  return saved.data ? NextResponse.json({ok:true}) : NextResponse.json({error:"Payment changed. Refresh before recording a resolution."},{status:409});
}
