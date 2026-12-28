import json, subprocess, sys, time
from playwright.sync_api import sync_playwright
U=json.load(open('./users.json')); C=json.load(open('./catalog.json'))
def totp(secret):
    return subprocess.check_output(['node','-e',f"import('./seed.mjs').then(async m=>console.log(await m.totp('{secret}')))"]).decode().strip()
errs=[]
def login(pg,u):
    pg.goto('http://127.0.0.1:5173/#login'); pg.wait_for_selector('#auth-email')
    pg.fill('#auth-email',u['email']); pg.fill('#auth-password',u['password']); pg.click('.auth-submit')
    pg.wait_for_selector('#auth-code'); pg.fill('#auth-code',totp(u['secret'])); pg.click('.auth-submit')
    pg.wait_for_selector('.profile-button',timeout=15000)
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    ctx=b.new_context(viewport={'width':1440,'height':900}); pg=ctx.new_page()
    pg.on('pageerror',lambda e: errs.append('PAGEERR '+str(e))); pg.on('console',lambda m: errs.append('CONSOLE '+m.text[:200]) if m.type=='error' else None)
    pg.goto('http://127.0.0.1:5173/'); pg.wait_for_timeout(1200); pg.screenshot(path='shots/01-home-anon.png')
    login(pg,U['maya']); pg.wait_for_timeout(1500); pg.screenshot(path='shots/02-home.png')
    pg.goto('http://127.0.0.1:5173/#explore'); pg.wait_for_selector('.service-card'); pg.wait_for_timeout(1500); pg.screenshot(path='shots/03-explore.png')
    pg.click('.service-card >> nth=0'); pg.wait_for_selector('.detail-content h1'); pg.wait_for_timeout(1200); pg.screenshot(path='shots/04-service.png')
    # book
    import datetime; d=(datetime.date.today()+datetime.timedelta(days=3)).isoformat()
    pg.fill('input[type=date]',d); pg.select_option('select',index=1) if False else None
    pg.click('button:has-text("Request booking")'); pg.wait_for_selector('.booking-detail',timeout=15000); pg.wait_for_timeout(1500); pg.screenshot(path='shots/05-booking.png')
    print('booking url',pg.url)
    pg.goto('http://127.0.0.1:5173/#wallet'); pg.wait_for_selector('.ledger-row'); pg.wait_for_timeout(1500); pg.screenshot(path='shots/06-wallet.png')
    pg.goto('http://127.0.0.1:5173/#wishes'); pg.wait_for_selector('.donate-button'); pg.wait_for_timeout(1500); pg.screenshot(path='shots/07-wishes.png')
    pg.click('.donate-button'); pg.wait_for_selector('.gift-success',timeout=15000); pg.wait_for_timeout(1800); pg.screenshot(path='shots/08-wish-given.png')
    print('tree stage',pg.get_attribute('[data-testid=community-tree]','data-stage'), pg.inner_text('.garden-stat strong'))
    pg.goto('http://127.0.0.1:5173/#bookings'); pg.wait_for_selector('.booking-row'); pg.wait_for_timeout(800); pg.screenshot(path='shots/09-bookings.png')
    pg.goto('http://127.0.0.1:5173/#profile'); pg.wait_for_selector('.profile-card h1'); pg.wait_for_timeout(800); pg.screenshot(path='shots/10-profile.png')
    pg.goto('http://127.0.0.1:5173/#notifications'); pg.wait_for_timeout(1500); pg.screenshot(path='shots/11-notes.png')
    # provider side
    ctx2=b.new_context(viewport={'width':1440,'height':900}); p2=ctx2.new_page(); p2.on('pageerror',lambda e: errs.append('PAGEERR2 '+str(e)))
    login(p2,U['hassan']); p2.goto('http://127.0.0.1:5173/#bookings'); p2.wait_for_selector('.booking-row'); p2.click('.booking-row .primary'); p2.wait_for_selector('button:has-text("Accept booking")'); p2.click('button:has-text("Accept booking")'); p2.wait_for_timeout(2000); p2.screenshot(path='shots/12-accepted.png')
    print('status',p2.inner_text('.detail-content .status'))
    p2.click('button:has-text("Message")'); p2.wait_for_selector('.chat-input input',timeout=15000); p2.fill('.chat-input input','Looking forward to our session!'); p2.click('.chat-input button'); p2.wait_for_selector('.bubble'); p2.wait_for_timeout(800); p2.screenshot(path='shots/13-chat.png')
    # maya reads it
    pg.goto('http://127.0.0.1:5173/#messages'); pg.wait_for_selector('.bubble',timeout=15000); pg.wait_for_timeout(1200); pg.screenshot(path='shots/14-chat-maya.png')
    # cancel preview
    pg.goto('http://127.0.0.1:5173/#bookings'); pg.wait_for_selector('.booking-row'); pg.click('.booking-row .primary'); pg.wait_for_selector('button:has-text("Preview cancellation")'); pg.click('button:has-text("Preview cancellation")'); pg.wait_for_selector('.modal'); pg.wait_for_timeout(600); pg.screenshot(path='shots/15-cancel-preview.png'); print('preview',pg.inner_text('.modal'))
    pg.click('.modal .outline')
    # admin
    ctx3=b.new_context(viewport={'width':1440,'height':900}); p3=ctx3.new_page(); p3.on('pageerror',lambda e: errs.append('PAGEERR3 '+str(e)))
    login(p3,U['admin']); p3.goto('http://127.0.0.1:5173/#admin'); p3.wait_for_timeout(1500); p3.screenshot(path='shots/16-admin.png')
    p3.goto('http://127.0.0.1:5173/#admin-audit'); p3.wait_for_timeout(2000); p3.screenshot(path='shots/17-audit.png')
    # reload persistence (refresh cookie)
    pg.reload(); pg.wait_for_selector('.profile-button',timeout=15000); print('session persisted after reload')
    print('ERRORS',errs); b.close()
