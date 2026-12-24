import { randomUUID } from "node:crypto";
import { InlineKeyboard, type Context } from "grammy";
import { DeliveryReceiptStore, type DeliveryReservation } from "../storage/delivery-receipts.js";
import type { AiQueryPipelineDeps } from "./ai-query-pipeline.js";
import { GroupPublisher } from "./publisher.js";

export type ApprovedAvatarReader = (chatId: number, userId: number, signal: AbortSignal, sourceMessageId?: number) => Promise<Buffer | null>;
type Deps = Pick<AiQueryPipelineDeps,"adminGuard" | "sandbox" | "audit" | "memoryDb" | "store">;
interface Pending {
  group: number; topic: number | undefined; message: number; prompt: number; requester: number;
  subject: number; sourceMessageId: number | undefined; expires: number; reservation: DeliveryReservation;
}

/** No image is read from the connected account until the subject approves this specific group request. */
export class AvatarConsent {
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly deps: Deps, private readonly readAvatar: ApprovedAvatarReader) {}

  private allowed(group: number, member: number) {
    return this.deps.adminGuard.isGroupAllowed(group) && !this.deps.memoryDb.listOptedOutUserIds(group).has(member);
  }

  async request(ctx: Context, subject: number, username: string | undefined, label: string, sourceMessageId?: number) {
    const msg=ctx.msg!, group=ctx.chat!.id, requester=ctx.from!.id, topic=msg.message_thread_id;
    for (const [key,item] of this.pending) if (item.expires <= Date.now()) this.pending.delete(key);
    const current = await ctx.api.getChat(group).catch(() => null);
    if (!this.allowed(group, subject) || msg.has_protected_content || current?.id !== group || current.has_protected_content) {
      return { notice: "Không thể chia sẻ ảnh trong nhóm này." };
    }
    if (this.pending.size>=64 || [...this.pending.values()].some(p=>p.group===group&&p.subject===subject)) {
      return {notice:"Đang có yêu cầu chờ xác nhận. Vui lòng thử lại sau."};
    }
    const receipts=new DeliveryReceiptStore(this.deps.sandbox);
    const reservation=await receipts.reserve({chatId:group,userId:requester,messageId:msg.message_id,topicId:topic},
      "member_avatar","current",{memberId:subject},"pending_consent");
    if (!reservation) return {notice:""};
    const token=randomUUID();
    const name=username?"@"+username:label.replace(/[\r\n]/g," ").slice(0,96);
    const prompt="Bot không xem được avatar trực tiếp. "+name+
      " có đồng ý cho tài khoản kết nối đọc ảnh đại diện hiện tại của mình và đăng một lần vào nhóm này không? Chỉ chính chủ được chọn trong 10 phút.";
    const keyboard=new InlineKeyboard().text("Đồng ý chia sẻ","ava:yes:"+token).text("Từ chối","ava:no:"+token);
    const result=await ctx.api.sendMessage(group,prompt,{reply_markup:keyboard,reply_parameters:{message_id:msg.message_id},
      ...(topic!==undefined?{message_thread_id:topic}:{})});
    this.pending.set(token, { group, topic, message: msg.message_id, requester, subject, sourceMessageId,
      prompt: result.message_id, reservation, expires: Date.now() + 600000 });
    return {promptId:result.message_id};
  }

  async decide(ctx: Context) {
    const query=ctx.callbackQuery, source=query?.message;
    const [,decision,token]=/^ava:(yes|no):([a-f0-9-]+)$/.exec(query?.data??"")??[];
    const item=token?this.pending.get(token):undefined;
    const answer=(text:string)=>ctx.answerCallbackQuery({text}).catch(()=>undefined);
    if (!token || !source || !item || item.expires<=Date.now() || source.chat.id!==item.group ||
      source.message_id!==item.prompt || source.message_thread_id!==item.topic || source.from?.id!==ctx.me.id) {
      await answer("Yêu cầu đã hết hạn hoặc không còn hợp lệ.");return;
    }
    if (query?.from.id!==item.subject || query.from.is_bot) {
      await answer("Chỉ người được hỏi mới có thể quyết định.");return;
    }
    this.pending.delete(token);
    const {group,subject,requester,topic,message,reservation}=item;
    const record=(status:"allowed"|"denied"|"error",detail:string)=>this.deps.audit.log({
      chatId:group,userId:subject,role:"member",action:"avatar:consent",status,detail});
    const finish=(text:string)=>ctx.editMessageText(text).catch(()=>undefined);
    if (decision!=="yes") {
      await answer("Đã từ chối.");await record("denied","declined");await finish("Thành viên đã từ chối chia sẻ avatar.");return;
    }
    await answer("Đang kiểm tra và tải ảnh đại diện…");
    const receipts=new DeliveryReceiptStore(this.deps.sandbox);
    let started=false;
    try {
      const check=async()=>{
        if (Date.now()>=item.expires || !this.allowed(group,subject) || await this.deps.store.getGroupMuteState(group)) return false;
        const current=await ctx.api.getChat(group);
        if (current.id!==group || current.has_protected_content) return false;
        for(const id of new Set([subject,requester])) {
          const member=await ctx.api.getChatMember(group,id);
          if (member.user.id!==id || member.user.is_bot || member.status==="left" || member.status==="kicked" ||
            (member.status==="restricted"&&!member.is_member)) return false;
        }
        return (await this.deps.adminGuard.verifyBotCanPublish(ctx.api,group,ctx.me.id,"photo")).allowed;
      };
      if (!await check()) throw Error("ineligible");
      await record("allowed","approved one group profile photo");
      const signal=AbortSignal.timeout(18000);
      const image = await this.readAvatar(group, subject, signal, item.sourceMessageId);
      signal.throwIfAborted();
      if (!image || !await check() || Date.now() >= item.expires) throw Error("unavailable");
      await receipts.approveConsent(reservation);
      let receipt:number|undefined;
      started=true;
      await new GroupPublisher(this.deps.sandbox,this.deps.adminGuard).publishPhoto(ctx.api,{
        targetChatId:group,topicId:topic,replyTo:message,botId:ctx.me.id,approvedAvatar:image,
        caption:"Ảnh đại diện Telegram được chính chủ đồng ý chia sẻ.",onReceipt:id=>{receipt=id;}
      });
      if (!receipt) throw Error("missing receipt");
      await receipts.finish(reservation,"delivered",[receipt]);
      await record("allowed","delivered receipt="+receipt);
      await finish("Đã gửi ảnh đại diện theo xác nhận của thành viên.");
    } catch {
      if (started) await receipts.finish(reservation,"unknown",[]).catch(()=>undefined);
      await record("error",started?"unconfirmed delivery":"no eligible photo");
      await finish(started?"Chưa xác nhận được kết quả gửi. Bot sẽ không gửi lặp.":"Không tải được avatar hoặc quyền chia sẻ đã thay đổi. Chưa gửi ảnh.");
    }
  }
}
