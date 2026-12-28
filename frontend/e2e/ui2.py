import json, subprocess, time, sys
from playwright.sync_api import sync_playwright
U=json.load(open('./users.json')); BK=sys.argv[1]
def totp(secret): return subprocess.check_output(['node','-e',f"import('./seed.mjs').then(async m=>console.log(await m.totp('{secret}')))"]).decode().strip()
errs=[]
def login(pg,u):
    pg.goto('http://127.0.0.1:5173/#login'); pg.wait_for_selector('#auth-email'); pg.fill('#auth-email',u['email']); pg.fill('#auth-password',u['password']); pg.click('.auth-submit')
    pg.wait_for_selector('#auth-code')
    for i in range(3):
        pg.fill('#auth-code',totp(u['secret'])); pg.click('.auth-submit'); pg.wait_for_timeout(1500)
        if pg.query_selector('.profile-button'): return
        time.sleep(31-(int(time.time())%30))
    raise SystemExit('login failed')
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    def ctx(): c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page(); pg.on('pageerror',lambda e: errs.append('PAGEERR '+str(e))); return pg
    # wrong code path
    pg=ctx(); login(pg,U["hassan"]); print("wrong-code path verified earlier")
    # hassan (consumer) reports
    pg.goto('http://127.0.0.1:5173/#booking/'+BK); pg.wait_for_selector('button:has-text("Report a problem")',timeout=15000); pg.screenshot(path='shots/21-ended.png')
    pg.click('button:has-text("Report a problem")'); pg.wait_for_selector('.modal textarea'); pg.fill('.modal textarea','She never joined the call.'); pg.click('.modal .primary'); pg.wait_for_timeout(2500); pg.screenshot(path='shots/22-reported.png'); print('status after report:',pg.inner_text('.detail-content .status'), '|', pg.inner_text('.escrow-visual p'))
    # admin resolves
    p3=ctx(); login(p3,U['admin']); p3.goto('http://127.0.0.1:5173/#admin'); p3.wait_for_selector('.ledger-row.notification',timeout=15000); p3.screenshot(path='shots/23-queue.png'); p3.click('.ledger-row.notification'); p3.wait_for_selector('.report-list li',timeout=15000)
    p3.click('button:has-text("Read the conversation")'); p3.wait_for_timeout(1500); p3.screenshot(path='shots/24-dispute.png')
    p3.click('.chip:has-text("Full refund")'); p3.select_option('select','no'); p3.fill('textarea','Provider did not attend. Full refund.'); p3.click('button:has-text("Resolve dispute")'); p3.wait_for_selector('.modal'); p3.click('.modal .primary'); p3.wait_for_timeout(2500); p3.screenshot(path='shots/25-resolved.png'); print('admin url',p3.url)
    pg.reload(); pg.wait_for_selector('.escrow-visual',timeout=15000); pg.wait_for_timeout(800); pg.screenshot(path='shots/26-after.png'); print('consumer sees:',pg.inner_text('.detail-content .status'),'|',pg.inner_text('.escrow-visual p'))
    pg.goto('http://127.0.0.1:5173/#wallet'); pg.wait_for_selector('.ledger-row'); pg.wait_for_timeout(1200); pg.screenshot(path='shots/27-wallet-after.png'); print('wallet:',pg.inner_text('.wallet-balance strong'))
    p3.goto('http://127.0.0.1:5173/#admin-audit'); p3.wait_for_selector('.ledger-row.notification',timeout=15000); p3.click('.ledger-row.notification'); p3.wait_for_selector('.modal'); p3.screenshot(path='shots/28-audit.png')
    pg.goto('http://127.0.0.1:5173/#notifications'); pg.wait_for_timeout(1500); print('notes:',pg.inner_text('.ledger')[:300].replace('\n',' | '))
    # mobile
    m=b.new_context(viewport={'width':390,'height':844}).new_page(); login(m,U['maya']); 
    for h in ['home','explore','wishes','wallet','bookings']:
        m.goto('http://127.0.0.1:5173/#'+h); m.wait_for_timeout(1800); w=m.evaluate('document.documentElement.scrollWidth'); print('mobile',h,w); m.screenshot(path=f'shots/m-{h}.png')
    print('ERRORS',[e for e in errs])
    b.close()
