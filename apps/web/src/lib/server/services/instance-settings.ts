import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import {
	authorize,
	DEFAULT_HEAVY_OPS_POLICY,
	type HeavyOp,
	type HeavyOpsPolicy,
	type MinRole
} from '../authz';
import type { AppContext, BaseContext } from '../context';
import type { DB } from '../db';
import { instanceSetting } from '../db/schema';
import { parse } from '../validation';

/** 設定の行は 1 つだけ。この ID で読み書きする（API キーの認証でも join する） */
export const INSTANCE_SETTING_ID = 1;
const MIN_ROLES: readonly MinRole[] = ['admin', 'member', 'guest'];

/** 重い操作の設定を読む文。ほかの読み取りと一緒に ctx.readBatch に入れて、D1 の往復を増やさない */
export function heavyOpsPolicyRead(db: DB) {
	return db
		.select({
			apiMinRole: instanceSetting.apiMinRole,
			exportMinRole: instanceSetting.exportMinRole,
			bulkEditMinRole: instanceSetting.bulkEditMinRole
		})
		.from(instanceSetting)
		.where(eq(instanceSetting.id, INSTANCE_SETTING_ID));
}

/** 列が null のとき（left join で行がないとき）は、その操作を既定値として読む */
type PolicyRow = {
	apiMinRole: string | null;
	exportMinRole: string | null;
	bulkEditMinRole: string | null;
};

const asMinRole = (value: string | null, op: HeavyOp): MinRole =>
	value !== null && (MIN_ROLES as readonly string[]).includes(value)
		? (value as MinRole)
		: DEFAULT_HEAVY_OPS_POLICY[op];

/** 行がなければ既定値。知らない値は、その操作だけ既定値に戻す */
export function toHeavyOpsPolicy(rows: PolicyRow[]): HeavyOpsPolicy {
	const [row] = rows;
	if (!row) return DEFAULT_HEAVY_OPS_POLICY;
	return {
		api: asMinRole(row.apiMinRole, 'api'),
		export: asMinRole(row.exportMinRole, 'export'),
		bulkEdit: asMinRole(row.bulkEditMinRole, 'bulkEdit')
	};
}

export async function getHeavyOpsPolicy(ctx: BaseContext): Promise<HeavyOpsPolicy> {
	const [rows] = await ctx.readBatch([heavyOpsPolicyRead(ctx.db)]);
	return toHeavyOpsPolicy(rows);
}

const MinRoleInput = v.picklist(MIN_ROLES, '選択肢から選んでください');
const PolicyInput = v.object({
	api: MinRoleInput,
	// CSV 出力はゲストに広げない（authz.ts の canHeavy）
	export: v.picklist(['admin', 'member'], '選択肢から選んでください'),
	bulkEdit: MinRoleInput
});

export async function updateHeavyOpsPolicy(
	ctx: AppContext,
	input: unknown
): Promise<HeavyOpsPolicy> {
	authorize(ctx.actor, 'settings:manage');
	const policy = parse(PolicyInput, input);
	const values = {
		apiMinRole: policy.api,
		exportMinRole: policy.export,
		bulkEditMinRole: policy.bulkEdit
	};
	await ctx.db
		.insert(instanceSetting)
		.values({ id: INSTANCE_SETTING_ID, ...values })
		.onConflictDoUpdate({ target: instanceSetting.id, set: { ...values, updatedAt: new Date() } });
	return policy;
}
