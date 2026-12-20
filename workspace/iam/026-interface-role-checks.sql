BEGIN;
-- Keep the existing evaluator identity, owner and service/execution guards.
-- UI requests use ordinary role gates; business handlers retain their own
-- approval/version checks. Scoped execution requests keep the original rules.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('iam.project_access(uuid,uuid,boolean)'::regprocedure);
 IF strpos(definition,'iam.interface_action')>0 THEN RETURN; END IF;
 IF strpos(definition,'IF operation=''approval.decide'' THEN')=0 OR strpos(definition,'IF grant_code IN (''A'',''L'') THEN')=0 THEN
  RAISE EXCEPTION 'Unexpected IAM evaluator';
 END IF;
 definition:=replace(definition,'IF operation=''approval.decide'' THEN',
  'IF NOT (coalesce(current_setting(''iam.interface_action'',true),'''')=''true'' AND nullif(current_setting(''iam.execution_id'',true),'''') IS NULL) AND operation=''approval.decide'' THEN');
 definition:=replace(definition,'IF operation=''artifacts.publish'' AND',
  'IF NOT (coalesce(current_setting(''iam.interface_action'',true),'''')=''true'' AND nullif(current_setting(''iam.execution_id'',true),'''') IS NULL) AND operation=''artifacts.publish'' AND');
 definition:=replace(definition,'IF grant_code IN (''A'',''L'') THEN',
  'IF grant_code IN (''A'',''L'') OR coalesce(current_setting(''iam.interface_action'',true),'''')=''true'' AND nullif(current_setting(''iam.execution_id'',true),'''') IS NULL AND grant_code IN (''O'',''R'') THEN');
 EXECUTE definition;
END $$;
COMMIT;
