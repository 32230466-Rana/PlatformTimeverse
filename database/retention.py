"""Invoke purge(connection, delete_private_object) from a trusted periodic job."""
def purge(connection, delete_private_object, limit=100):
    if connection.autocommit:
        raise ValueError("Use a dedicated transactional connection")
    with connection, connection.cursor() as cur:
        cur.execute("""SELECT id,storage_key FROM tv.report_attachments
          WHERE deleted_at IS NULL AND delete_after<=clock_timestamp()
          ORDER BY delete_after,id LIMIT %s FOR UPDATE SKIP LOCKED""",(limit,))
        items=cur.fetchall()
        for item,key in items:
            if delete_private_object(key) is not True:
                raise RuntimeError("Deletion not confirmed")
            cur.execute("UPDATE tv.report_attachments SET deleted_at=clock_timestamp() WHERE id=%s",(item,))
            cur.execute("INSERT INTO tv.audit_logs(action,entity_type,entity_id,outcome) VALUES('EVIDENCE_DELETE','report_attachments',%s,'SUCCESS')",(item,))
        return len(items)
