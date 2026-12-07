-- 破甲功能：策略绑定增加注入模式（MySQL）
-- 对标 sub2api-armor-break 的 armor_break_mode：
--   replace = 整段替换上游 system 指令（默认，破甲强度最高）
--   prepend = 策略前置、保留原 system 指令
-- 历史行回填 'replace'（与 sub2api-armor-break 默认一致）。
-- MySQL 的 ADD COLUMN 不支持 IF NOT EXISTS，重复执行会报错；迁移脚本按版本表去重，正常只跑一次。
ALTER TABLE strategy_bindings ADD COLUMN mode VARCHAR(16) NOT NULL DEFAULT 'replace';
