"""Run once after `superset db upgrade && superset init`; idempotent."""
import os
from sqlalchemy import create_engine, text
from superset.app import create_app
writer = create_engine(os.environ['REPORTING_WRITER_URI'])
with writer.begin() as conn:
    conn.execute(text('CREATE TABLE IF NOT EXISTS autopm_operation_receipts(id uuid PRIMARY KEY, action text NOT NULL, request_hash text NOT NULL, result jsonb, completed_at timestamptz)'))
    conn.execute(text("UPDATE autopm_operation_receipts SET result=result-'recovery' WHERE result ? 'recovery'"))
    for column, type_ in [('gantt_end','date'),('hierarchy_label','text'),('undated','boolean'),('dependencies','text'),('epic_id','bigint'),('epic','text'),('story_id','bigint'),('story','text'),('root_id','bigint')]:
        conn.execute(text(f'ALTER TABLE work_items ADD COLUMN IF NOT EXISTS {column} {type_}'))
writer.dispose()
app = create_app()
with app.app_context():
    from superset import db, security_manager as sm
    from superset.models.core import Database
    from superset.connectors.sqla.models import SqlaTable, SqlMetric
    # Read-only connection sees only this project's current analytical tables.
    database = db.session.query(Database).filter_by(database_name='Project current data').one_or_none()
    if database is None:
        database = Database(database_name='Project current data', sqlalchemy_uri=os.environ['REPORTING_READER_URI'], expose_in_sqllab=False, allow_run_async=False, allow_dml=False, allow_ctas=False, allow_cvas=False)
        db.session.add(database); db.session.commit()
    table = db.session.query(SqlaTable).filter_by(table_name='work_items').one_or_none()
    if table is None:
        table = SqlaTable(table_name='work_items', schema='public', database=database)
        db.session.add(table); db.session.commit(); table.fetch_metadata(); db.session.commit()
    table.fetch_metadata()
    table.description='Current project OpenProject data. Completion uses eligible terminal Tasks only; missing estimates remain unavailable. Gantt uses start_date and gantt_end; end_date retains the inclusive tracker due date. Dependencies preserve original tracker type/direction/lag; undated work is separate.'
    labels={'effort':'Estimated effort (hours; missing is unavailable)','eligible':'Eligible terminal Task','epic':'Epic','story':'User Story','start_date':'Start date (date-only)','end_date':'Due date (inclusive)','gantt_end':'Gantt end bound (day after inclusive due date)','hierarchy_label':'Work hierarchy','undated':'Undated work','dependencies':'Dependencies (from, to, tracker type, lag)'}
    for column in table.columns:
        if column.column_name in labels: column.verbose_name=labels[column.column_name]
    db.session.commit()
    role = sm.add_role('AutoPMProjectMember')
    # Gamma's reads plus native chart/dashboard authoring. No Alpha/Admin/SQL Lab,
    # database/dataset editing, user administration, uploads or arbitrary connections.
    base = sm.find_role('Gamma')
    role.permissions = list(base.permissions)
    for p in sm.find_role('Alpha').permissions:
        view = p.view_menu.name
        if view in {'Chart', 'Dashboard', 'Explore', 'SliceModelView', 'DashboardModelView', 'Slice', 'DashboardFilterStateRestApi', 'DashboardPermalinkRestApi', 'ExploreFormDataRestApi', 'ExplorePermalinkRestApi'} and p not in role.permissions:
            role.permissions.append(p)
    perm = sm.find_permission_view_menu('datasource_access', table.get_perm())
    if perm and perm not in role.permissions: role.permissions.append(perm)
    activity = db.session.query(SqlaTable).filter_by(table_name='integration_activity').one_or_none()
    if activity is None:
        activity = SqlaTable(table_name='integration_activity', schema='public', database=database)
        db.session.add(activity)
        db.session.commit()
    activity.fetch_metadata()
    db.session.commit()
    perm = sm.find_permission_view_menu('datasource_access', activity.get_perm())
    if perm and perm not in role.permissions: role.permissions.append(perm)
    user = sm.find_user(username='project-member')
    if not user:
        user = sm.add_user('project-member', 'Project', 'Member', 'project-member@autopm.invalid', role, password=os.urandom(48).hex())
    user.roles = [role]
    db.session.commit()

    for name, expression in {
        'count': 'COUNT(*)',
        'eligible_task_count': 'COUNT(*) FILTER (WHERE eligible)',
        'closed_task_count': 'COUNT(*) FILTER (WHERE eligible AND closed)',
        'estimate_coverage': 'COUNT(effort) FILTER (WHERE eligible)::float / NULLIF(COUNT(*) FILTER (WHERE eligible),0)',
        'task_weighted_completion': 'CASE WHEN COUNT(effort) FILTER (WHERE eligible)=COUNT(*) FILTER (WHERE eligible) THEN 100.0*SUM(CASE WHEN eligible AND closed THEN effort ELSE 0 END)/NULLIF(SUM(CASE WHEN eligible THEN effort ELSE 0 END),0) END'
    }.items():
        metric = db.session.query(SqlMetric).filter_by(table_id=table.id, metric_name=name).one_or_none()
        if metric is None:
            db.session.add(SqlMetric(table_id=table.id, metric_name=name, expression=expression))
    db.session.commit()
