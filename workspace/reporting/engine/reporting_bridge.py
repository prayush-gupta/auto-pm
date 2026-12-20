"""Narrow Auto-PM bridge; Superset remains owner of chart and layout definitions."""
import copy
import hashlib
import hmac
import json
import os
import uuid
from datetime import datetime, timezone
from flask import abort, jsonify, request, g
from flask_login import login_user
from sqlalchemy import create_engine, text
from sqlalchemy.pool import NullPool

PROJECT = os.environ['REPORTING_PROJECT']
TOKEN = os.environ['REPORTING_BRIDGE_TOKEN']
PREFIX = os.environ['REPORTING_PREFIX']
EMPTY_LAYOUT = {'DASHBOARD_VERSION_KEY':'v2','ROOT_ID':{'id':'ROOT_ID','type':'ROOT','children':['GRID_ID']},'GRID_ID':{'id':'GRID_ID','type':'GRID','children':[]}}

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False)

def mutate_app(app):
    # All traffic, including static assets and native query endpoints, requires this
    # secret. Only Auto-PM's membership-checked gateway knows it. No public login.
    @app.before_request
    def trusted_request():
        if not hmac.compare_digest(request.headers.get('X-AutoPM-Bridge', ''), TOKEN):
            abort(403)
        if request.headers.get('X-AutoPM-Project') != PROJECT:
            abort(403)
        from superset import security_manager
        user = security_manager.find_user(username='project-member')
        if not user:
            abort(503, 'Initialize project engine first')
        login_user(user, remember=False, force=True)
        import re
        resource = re.search(r'/api/v1/(chart|dashboard)/(\d+)/?$', request.path)
        if resource:
            from superset import db
            from superset.models.dashboard import Dashboard
            from superset.models.slice import Slice
            model = Dashboard if resource[1] == 'dashboard' else Slice
            if request.method in ('PUT','DELETE'):
                db.session.execute(text(f'SELECT id FROM {model.__tablename__} WHERE id=:id FOR UPDATE'),{'id':int(resource[2])})
            row = db.session.get(model, int(resource[2]))
            if row:
                token = hashlib.sha256(canonical({'changed': str(row.changed_on), 'params': getattr(row, 'params', None), 'layout': getattr(row, 'position_json', None)}).encode()).hexdigest()
                g.autopm_resource = (model, int(resource[2]))
                g.autopm_etag = '"'+token+'"'
                if request.method in ('PUT', 'DELETE') and request.headers.get('If-Match') != g.autopm_etag:
                    abort(409, 'This native design changed. Reload before saving.')
        if request.path.startswith('/autopm/'):
            # These endpoints are server-to-server; native routes retain CSRF.
            app.extensions['csrf'].exempt(bridge)

    @app.after_request
    def concurrency(response):
        if getattr(g, 'autopm_resource', None):
            from superset import db
            row = db.session.get(*g.autopm_resource)
            if row:
                token = hashlib.sha256(canonical({'changed': str(row.changed_on), 'params': getattr(row, 'params', None), 'layout': getattr(row, 'position_json', None)}).encode()).hexdigest()
                response.headers['ETag'] = '"'+token+'"'
                response.headers['X-AutoPM-Revision'] = '"'+token+'"' 
        if response.mimetype == 'text/html' and not response.direct_passthrough:
            html = response.get_data(as_text=True)
            response.set_data(html.replace('<head>', '<head><script src="'+PREFIX+'/autopm/concurrency.js"></script>', 1))
        return response

    @app.route('/autopm/concurrency.js')
    def concurrency_script():
        from flask import send_file
        return send_file('/app/pythonpath/concurrency.js', mimetype='text/javascript')

    @app.route('/autopm/<action>', methods=['GET', 'POST'])
    @app.extensions['csrf'].exempt
    def bridge(action):
        from superset import db
        from superset.models.dashboard import Dashboard
        from superset.models.slice import Slice
        from superset.connectors.sqla.models import SqlaTable
        body = request.get_json(silent=True) or {}
        operation = body.get('operationId')
        if operation:
            import uuid
            try: operation = str(uuid.UUID(operation))
            except (ValueError, TypeError, AttributeError): abort(400)
        request_hash = hashlib.sha256(canonical({k:v for k,v in body.items() if k != 'operationId'}).encode()).hexdigest()
        def replay(connection):
            if not operation: return None
            connection.execute(text("INSERT INTO autopm_operation_receipts(id,action,request_hash) VALUES(:id,:action,:hash) ON CONFLICT DO NOTHING"), {'id':operation,'action':action,'hash':request_hash})
            row = connection.execute(text('SELECT action,request_hash,result FROM autopm_operation_receipts WHERE id=:id FOR UPDATE'), {'id':operation}).mappings().one()
            if row['action'] != action or row['request_hash'] != request_hash: abort(409, 'Operation key changed')
            return row['result']
        def save_result(connection, result):
            if operation:
                connection.execute(text('UPDATE autopm_operation_receipts SET result=CAST(:result AS jsonb),completed_at=now() WHERE id=:id'), {'id':operation,'result':canonical(result)})
            return result
        if action == 'data-state':
            reader = create_engine(os.environ['REPORTING_READER_URI'], poolclass=NullPool)
            try:
                with reader.connect() as connection:
                    state = connection.execute(text('SELECT generation,refreshed_at FROM refresh_state')).mappings().one()
                    return jsonify(generation=state['generation'], refreshedAt=str(state['refreshed_at']))
            finally: reader.dispose()
        if action == 'capabilities':
            db.session.execute(text('SELECT id FROM autopm_operation_receipts LIMIT 0'))
            return jsonify(operationReceipts=1, dataVersions=1, designVersions=1)
        if action in ('create','restore','clear'):
            previous_result = replay(db.session)
            if previous_result is not None: return jsonify(previous_result)
        dataset = db.session.query(SqlaTable).filter_by(table_name='work_items').one()
        if action == 'sync':
            engine = create_engine(os.environ['REPORTING_WRITER_URI'], poolclass=NullPool)
            rows = body['rows']
            with engine.begin() as conn:
                previous_result = replay(conn)
                if previous_result is not None: return jsonify(previous_result)
                if 'activity' in body:
                    conn.execute(text('DELETE FROM integration_activity'))
                    if body['activity']:
                        conn.execute(text('INSERT INTO integration_activity(source,record_type,reference,label,state,recorded_at,quantity) VALUES (:source,:record_type,:reference,:label,:state,:recorded_at,:quantity)'), body['activity'])
                conn.execute(text('DELETE FROM work_items'))
                for row in rows:
                    conn.execute(text('INSERT INTO work_items(id,parent,subject,type,status,closed,eligible,effort,start_date,end_date,milestone,assignee,tracker_percentage,risk,gantt_end,hierarchy_label,undated,dependencies,epic_id,epic,story_id,story,root_id) VALUES(:id,:parent,:subject,:type,:status,:closed,:eligible,:effort,:start,:end,:milestone,:assignee,:trackerPercentage,:risk,:endExclusive,:hierarchyLabel,:undated,:dependencies,:epicId,:epic,:storyId,:story,:rootId)'), {**row, **{k:row.get(k) for k in ('epicId','epic','storyId','story','rootId')}, 'endExclusive': row.get('endExclusive',row.get('end')), 'hierarchyLabel':row.get('hierarchyLabel',row['subject']), 'undated':row.get('undated',False), 'dependencies':canonical(row.get('dependencies',[])), 'risk': canonical(row['risk']) if row.get('risk') is not None else None})
                generation = conn.execute(text('UPDATE refresh_state SET refreshed_at=:at, generation=generation+1 RETURNING generation'), {'at': body['readAt']}).scalar_one()
                save_result(conn, {'ok': True, 'generation': generation})
            engine.dispose()
            from superset.extensions import cache_manager
            cache_manager.data_cache.clear()
            return jsonify(ok=True, generation=generation)
        if action == 'list':
            return jsonify(reports=[{'id': d.id, 'title': d.dashboard_title} for d in db.session.query(Dashboard).all()])
        if action == 'create':
            dashboard = Dashboard(dashboard_title=str(body.get('title', 'Untitled report'))[:160], position_json=canonical(EMPTY_LAYOUT), json_metadata='{}', owners=[__import__('flask_login').current_user._get_current_object()])
            db.session.add(dashboard); db.session.flush()
            result = save_result(db.session, {'id':dashboard.id})
            db.session.commit()
            return jsonify(result)
        if action in ('restore','clear'):
            db.session.execute(text('SELECT id FROM dashboards WHERE id=:id FOR UPDATE'),{'id':int(body.get('id',0))})
        dashboard = db.session.get(Dashboard, int(body.get('id') or request.args.get('id', 0)))
        if not dashboard:
            abort(404)
        if action in ('restore','clear') and dashboard.slices:
            db.session.execute(text('SELECT id FROM slices WHERE id=ANY(:ids) ORDER BY id FOR UPDATE'),{'ids':sorted(s.id for s in dashboard.slices)})
            db.session.expire_all()
        def design():
            return {'engine': 'superset', 'engineVersion': '6.1.0', 'schemaVersion': 1,
                    'title': dashboard.dashboard_title, 'layout': json.loads(dashboard.position_json or '{}'),
                    'metadata': json.loads(dashboard.json_metadata or '{}'),
                    'charts': [{'key': str(s.id), 'name': s.slice_name, 'viz_type': s.viz_type,
                                'params': json.loads(s.params or '{}')} for s in dashboard.slices]}
        if action == 'design':
            value = design()
            return jsonify(design=value, token=hashlib.sha256(canonical(value).encode()).hexdigest())
        if action == 'restore':
            value = body['design']
            # IDs are fresh even on restore; retained checkpoints are immutable.
            previous = design()
            expected = hashlib.sha256(canonical(previous).encode()).hexdigest()
            if body.get('token') != expected:
                abort(409, 'Report changed; reload before restoring')
            mapping = {}
            slices = []
            for c in value['charts']:
                params = copy.deepcopy(c['params'])
                for k in ('datasource', 'slice_id', 'dashboardId', 'datasource_id', 'datasource_type'):
                    params.pop(k, None)
                params['datasource'] = f'{dataset.id}__table'
                if c['viz_type']=='gantt_chart': params.setdefault('y_axis_title_margin',200)
                s = Slice(slice_name=c['name'], viz_type=c['viz_type'], datasource_id=dataset.id, datasource_type='table', params=canonical(params), owners=[__import__('flask_login').current_user._get_current_object()])
                db.session.add(s); db.session.flush(); mapping[c['key']] = s.id
                params['slice_id'] = s.id; s.params = canonical(params); slices.append(s)
            layout = copy.deepcopy(value['layout'])
            for node in layout.values():
                if isinstance(node, dict) and isinstance(node.get('meta'), dict):
                    old = str(node['meta'].get('chartId', ''))
                    if old in mapping: node['meta']['chartId'] = mapping[old]
            dashboard.dashboard_title = value['title']
            dashboard.position_json = canonical(layout)
            metadata = copy.deepcopy(value.get('metadata', {}))
            def rebind(v):
                if isinstance(v, list): return [rebind(x) for x in v]
                if not isinstance(v, dict): return v
                out = {}
                for key, child in v.items():
                    if key in ('datasetId', 'dataset_id', 'datasource_id'): out[key] = dataset.id
                    elif key in ('chartId', 'chart_id', 'slice_id'): out[key] = mapping.get(str(child), child)
                    else: out[key] = rebind(child)
                return out
            metadata = rebind(metadata)
            for filter_ in metadata.get('native_filter_configuration',[]):
                for target in filter_.get('targets',[]): target['datasetId']=dataset.id
            for key in ('expanded_slices','timed_refresh_immune_slices'):
                if isinstance(metadata.get(key), list): metadata[key] = [mapping.get(str(x),x) for x in metadata[key]]
            if isinstance(metadata.get('chart_configuration'),dict): metadata['chart_configuration'] = {str(mapping.get(str(k),k)):v for k,v in metadata['chart_configuration'].items()}
            dashboard.json_metadata = canonical(metadata)
            old_slices=list(dashboard.slices)
            dashboard.slices = slices
            db.session.flush()
            for old in old_slices:
                if not old.dashboards: db.session.delete(old)
            result = save_result(db.session, {'ok':True,'mapping':mapping,'token':hashlib.sha256(canonical(design()).encode()).hexdigest()})
            db.session.commit()
            return jsonify(result)
        if action == 'clear':
            previous = design()
            if body.get('token') != hashlib.sha256(canonical(previous).encode()).hexdigest(): abort(409)
            old_slices=list(dashboard.slices)
            dashboard.position_json = canonical(EMPTY_LAYOUT); dashboard.json_metadata = '{}'; dashboard.slices = []
            db.session.flush()
            for old in old_slices:
                if not old.dashboards: db.session.delete(old)
            result = save_result(db.session, {'token':hashlib.sha256(canonical(design()).encode()).hexdigest()})
            db.session.commit(); return jsonify(result)
        abort(404)
