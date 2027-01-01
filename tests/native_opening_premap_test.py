"""Compile current pre-map admission and placement functions against owned fixtures."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1] / "experiments/ghost-cursor/plugin/ghostinput.cpp"


def definition(source, signature):
    start = source.index(signature)
    return source[start:source.index("\n}\n", start) + 3]


class PremapTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="orbit-premap-tests-")
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.root = Path(cls.tmp.name)
        source = SOURCE.read_text()
        pure = source[source.index("// BEGIN opening-launch"):source.index("// END opening-launch")]
        ticket = source[source.index("// BEGIN opening-lifetime"):source.index("static void openingProtocolRequest(")]
        control = source[source.index("// BEGIN opening-control"):source.index("// END opening-control")]
        placement = source[source.index("// BEGIN opening-placement"):source.index("// END opening-placement")]
        request = source[source.index('static std::string openingRequest('):source.index('// BEGIN opening-control')]
        pure = pure.replace('const std::string& proc = "/proc"', 'const std::string& proc = fixtureProc')
        pure = pure.replace('const std::string& root = "/sys/fs/cgroup"', 'const std::string& root = fixtureGroups')
        pure = pure.replace('const std::string& groups = "/sys/fs/cgroup"', 'const std::string& groups = fixtureGroups')
        identity = definition(source, "static pid_t openingWindowPid(")
        wrappers = definition(source, "static bool privateStaticRules(") + definition(source, "static void privateStaticRecheck(")
        # Only filesystem roots and deliberate I/O failure are injected. Matching is production code.
        pure = pure.replace('if (pid <= 0 || pid > 2147483647)', 'if (fixtureThrows) throw std::runtime_error("fixture read failure"); if (pid <= 0 || pid > 2147483647)')
        fixture = r'''
#include <format>
#include <functional>
#include <optional>
#include <string>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <sys/stat.h>
#include <unistd.h>
#include <memory>
#include <chrono>
#include <map>
#include <set>
#include <regex>
#include <stdexcept>
#include <vector>
template<class T> using SP=std::shared_ptr<T>;
template<class T> using WP=std::weak_ptr<T>;
struct Client {pid_t pid=100;uid_t uid=getuid();};
using wl_client=Client;
static std::string fixtureProc,fixtureGroups;
static bool fixtureThrows=false;
struct CWLSurfaceResource {Client* owner;Client* client(){return owner;}};
static void wl_client_get_credentials(Client*c,pid_t*p,uid_t*u,void*){*p=c->pid;*u=c->uid;}
struct CHyprSignalListener {};
struct Event {std::function<void()>callback;auto listen(std::function<void()>f){callback=std::move(f);return CHyprSignalListener{};}void emit(){if(callback)callback();}};
struct Xdg {struct {Event unmap,destroy;}m_events;};
namespace Desktop::View {const unsigned WINDOW_STATE_FIRST_MAP=1;}
struct Workspace {std::string name="5";const std::string&addressableName(){return name;}};
struct Window {unsigned m_state=Desktop::View::WINDOW_STATE_FIRST_MAP;std::shared_ptr<Workspace>m_workspace=std::make_shared<Workspace>();struct {Event unmap,destroy;}m_events;
 bool isMapped=true,x11=false,backendValid=true;pid_t xpid=0;uint64_t stable=1;std::shared_ptr<Window>parent;std::shared_ptr<CWLSurfaceResource>surface;
 bool mapped(){return isMapped;}auto resource(){return surface;}
 struct Backend{bool x11,available;pid_t process;bool valid(){return available;}pid_t pid(){return process;}std::shared_ptr<Window>ancestor;bool isX11(){return x11;}auto parent(){return ancestor;}};
 struct Metadata{uint64_t value;auto stableID(){return value;}};
 Backend backend(){return{x11,backendValid,xpid,parent};}Metadata metadata(){return{stable};}
};
using PHLWINDOW=std::shared_ptr<Window>;using PHLWINDOWREF=std::weak_ptr<Window>;
namespace Desktop {struct State{std::vector<PHLWINDOW> entries;auto&windows(){return entries;}};static State state;static auto windowState(){return &state;}}
namespace Math{struct SExpressionVec2{std::string x,y;};}
namespace Desktop::Types{const int PRIORITY_SET_PROP=1;}
namespace Desktop::Rule {enum eRuleProperty:unsigned {RULE_PROP_NONE=0,RULE_PROP_FIRST_MAP=1};}
namespace Desktop::Rule{struct CWindowRuleApplicator{
 std::weak_ptr<Window>m_window;
 struct {std::string workspace="owner";std::optional<bool>noInitialFocus,floating,center;std::optional<Math::SExpressionVec2>size;}static_;
 struct Property{bool value=true;int calls=0;void set(bool v,int){value=v;++calls;}}activate;
 auto&focusOnActivate(){return activate;}
};}
static bool admissionPaused=false;
struct Lease{bool paused=false,busy=false;};
static Lease*fixtureLease=nullptr;
static auto applicationLeaseForClient(Client*){return fixtureLease;}
static bool ownerInputActive(const Lease&lease){return lease.busy;}
'''
        stubs = r'''
struct CFunctionHook {void*m_original;};
static bool originalRead(Desktop::Rule::CWindowRuleApplicator*r,bool){r->static_.workspace="toolkit";return true;}
static void originalRecheck(Desktop::Rule::CWindowRuleApplicator*r){r->static_.workspace="toolkit-recheck";}
static CFunctionHook readHook{reinterpret_cast<void*>(originalRead)},recheckHook{reinterpret_cast<void*>(originalRecheck)};
static auto staticRulesHook=&readHook;static auto staticRecheckHook=&recheckHook;
static void enforceApplicationRules(Desktop::Rule::CWindowRuleApplicator*,bool){}
'''
        main = r'''
static void write(const std::string&p,const std::string&s){std::ofstream out(p);out<<s;}
static void proc(const std::string&root,long pid,unsigned long long start,const std::string&group){
 auto dir=root+"/"+std::to_string(pid);std::filesystem::create_directories(dir);
 std::string value=std::to_string(pid)+" (fixture) S";
 for(int i=4;i<22;++i)value+=" 0";
 write(dir+"/stat",value+" "+std::to_string(start)+"\n");write(dir+"/cgroup","0::"+group+"\n");
}
int main(int argc,char**argv){
 const int test=std::stoi(argv[1]);const std::string root=argv[2],procs=root+"/proc",groups=root+"/groups",token(32,'a');
 fixtureProc=procs;fixtureGroups=groups;
 const auto uid=std::to_string(getuid()),scope="orbit-open-"+token+".scope";
 const auto group="/user.slice/user-"+uid+".slice/user@"+uid+".service/app.slice/"+scope;
 std::filesystem::create_directories(groups+group);proc(procs,100,90,group);
 opening_launch::Plan plan;
 if(test==0){
  for(const auto v:{"0","-1","2147483648","1x","01","18446744073709551616"}){opening_launch::Plan p;if(opening_launch::prepare(p,v,"960","640"))return 1;}
  if(opening_launch::prepare(plan,"5","319","640")||opening_launch::prepare(plan,"5","960","239"))return 2;
  if(!opening_launch::prepare(plan,"5","960","640")||opening_launch::prepare(plan,"5","960","640"))return 3;return 0;
 }
 opening_launch::prepare(plan,"5","960","640");
 if(test==1){
  if(opening_launch::bind(plan,token,"100","91",scope,procs,groups))return 1;
  if(opening_launch::bind(plan,token,"100","90","other.scope",procs,groups))return 2;
  if(!opening_launch::bind(plan,token,"100","90",scope,procs,groups))return 3;
  if(opening_launch::bind(plan,token,"100","90",scope,procs,groups))return 4;
  if(!opening_launch::matches(plan,100,procs,groups))return 5;
  proc(procs,101,91,group);if(!opening_launch::matches(plan,101,procs,groups))return 6;
  proc(procs,102,89,group);if(opening_launch::matches(plan,102,procs,groups))return 7;
  proc(procs,103,91,"/owner");if(opening_launch::matches(plan,103,procs,groups))return 8;
  // Detached fresh descendants remain bound to the retained exact scope.
  std::filesystem::remove_all(procs+"/100");if(!opening_launch::matches(plan,101,procs,groups))return 9;
  proc(procs,100,200,"/owner");if(opening_launch::matches(plan,100,procs,groups))return 10;
  return 0;
 }
 if(test==2){
  opening_launch::bind(plan,token,"100","90",scope,procs,groups);
  std::filesystem::rename(groups+group,groups+group+"-old");std::filesystem::create_directories(groups+group);
  if(opening_launch::matches(plan,100,procs,groups))return 1;return 0;
 }
 if(test==3){
  proc(procs,100,90,"/owner");if(opening_launch::bind(plan,token,"100","90",scope,procs,groups))return 1;
  proc(procs,100,90,group);write(procs+"/100/stat","100 (fixture) Z");
  if(opening_launch::bind(plan,token,"100","90",scope,procs,groups))return 2;return 0;
 }
 if(test==4){
  auto refused=[&](const std::string&s){try{openingControlRequest(s);return false;}catch(...){return true;}};
  if(!refused("ghost-opening prepare "+token+" 5 960 640"))return 1;
  if(openingControlRequest("ghost-opening register "+token)!="ok")return 2;
  if(!refused("ghost-opening prepare "+token+" 5 960 640 extra"))return 3;
  if(openingControlRequest("ghost-opening prepare "+token+" 5 960 640")!="ok pre-map-fresh-v1")return 4;
  if(!refused("ghost-opening prepare "+token+" 5 960 640"))return 5;
  if(!refused("ghost-opening bind "+token+" 0 1 "+scope))return 6;
  openingTickets.at(token).expires=std::chrono::steady_clock::now()-std::chrono::seconds(1);
  if(!refused("ghost-opening bind "+token+" 100 90 "+scope))return 7;
  return 0;
 }
 Client client;auto window=std::make_shared<Window>();window->surface=std::make_shared<CWLSurfaceResource>(CWLSurfaceResource{&client});
 Desktop::Rule::CWindowRuleApplicator rules;rules.m_window=window;
 opening_launch::bind(plan,token,"100","90",scope,procs,groups);SOpeningTicket ticket{std::chrono::steady_clock::now()+std::chrono::seconds(90)};ticket.launch=plan;openingTickets.emplace(token,ticket);
 if(test==5){
  applyOpeningRules(&rules, openingRulePhase(&rules));
  if(rules.static_.workspace!="5 silent"||rules.static_.noInitialFocus!=true||rules.static_.floating!=true||rules.static_.center!=true||rules.activate.value)return 1;
  if(!rules.static_.size||rules.static_.size->x!="960"||rules.static_.size->y!="640")return 2;
  window->isMapped=true;window->m_state=0;rules.static_.workspace="owner-later";rules.static_.size=Math::SExpressionVec2{"400","300"};
  applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="owner-later"||rules.static_.size->x!="400"||rules.activate.calls!=1)return 3;
  return 0;
 }
 if(test==6){
  for(int i=0;i<7;++i){
   rules.static_.workspace="owner";window->isMapped=true;window->m_state=Desktop::View::WINDOW_STATE_FIRST_MAP;window->x11=false;admissionPaused=false;client.pid=100;client.uid=getuid();
   openingTickets.at(token).ambiguous=false;openingTickets.at(token).launch.bound=true;
   if(i==0)window->m_state=0;if(i==1)window->x11=true;if(i==2)admissionPaused=true;
   if(i==3)client.pid=101;if(i==4)client.uid=getuid()+1;if(i==5)openingTickets.at(token).ambiguous=true;
   if(i==6)openingTickets.at(token).launch.bound=false;
   applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="owner"||rules.activate.calls)return i+1;
  }return 0;
 }
 if(test==8){
  applyOpeningRules(&rules, openingRulePhase(&rules));window->isMapped=true;
  auto child=std::make_shared<Window>();child->stable=2;child->parent=window;child->surface=window->surface;
  rules.m_window=child;rules.static_.workspace="owner";rules.static_.floating=false;rules.static_.center=false;rules.static_.size=Math::SExpressionVec2{"400","300"};
  applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="5 silent"||rules.static_.floating!=false||rules.static_.center!=false||rules.static_.size->x!="400")return 1;
  child->parent.reset();child->stable=3;rules.static_.workspace="owner";applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="owner")return 2;
  return 0;
 }
 if(test==10){fixtureThrows=true;applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="owner"||rules.activate.calls)return 1;return 0;}
 if(test==9){
  Lease lease;fixtureLease=&lease;lease.paused=true;applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="owner"||rules.activate.calls)return 1;
  lease.paused=false;lease.busy=true;applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="owner"||rules.activate.calls)return 2;
  if(openingTickets.at(token).primary)return 3;return 0;
 }
 if(test==7){
  openingTickets.emplace(std::string(32,'b'),ticket);applyOpeningRules(&rules, openingRulePhase(&rules));
  if(rules.static_.workspace!="owner"||rules.activate.calls)return 1;
  openingTickets.erase(std::string(32,'b'));openingTickets.at(token).expires=std::chrono::steady_clock::now()-std::chrono::seconds(1);
  applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="5 silent"||rules.activate.calls!=1)return 2;return 0;
 }
 if(test==11){
  openingRequest("forget",token);openingTickets.at(token).expires=std::chrono::steady_clock::now()-std::chrono::hours(24);
  std::filesystem::remove_all(procs+"/100");proc(procs,101,91,group);client.pid=101;openingTickets.at(token).launch.pid=101;
  applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="5 silent")return 1;
  if(openingRequest("info",token).find("\"windows\":[]")==std::string::npos)return 2;
  return 0;
 }
 if(test==12){
  openingRequest("forget",token);std::filesystem::rename(groups+group,groups+group+"-old");std::filesystem::create_directories(groups+group);
  pruneOpeningTickets();if(!openingTickets.empty())return 1;return 0;
 }
 if(test==13){
  // Unrelated owner input must not cancel a pending launch. Exact-scope input must.
  proc(procs,102,100,"/owner");client.pid=102;releaseOpeningOwnerInput(&client, {});if(openingTickets.empty())return 1;
  client.pid=100;releaseOpeningOwnerInput(&client, {});if(!openingTickets.empty())return 2;
  applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="owner")return 3;return 0;
 }
 if(test==14){
  applyOpeningRules(&rules, openingRulePhase(&rules));window->isMapped=true;
  window->m_events.unmap.emit();pruneOpeningTickets();if(!openingTickets.empty())return 1;
  rules.static_.workspace="owner";window->isMapped=false;applyOpeningRules(&rules, openingRulePhase(&rules));if(rules.static_.workspace!="owner")return 2;return 0;
 }
 if(test==15){
  applyOpeningRules(&rules, openingRulePhase(&rules));if(!openingPrimary(window))return 1;
  auto other=std::make_shared<Window>();other->stable=2;retireOpeningPrimary(other);if(openingTickets.empty())return 2;
  retireOpeningPrimary(window);if(!openingTickets.empty())return 3;return 0;
 }
 if(test==16){
  openingTickets.clear();openingRequest("register",token);openingRequest("forget",token);if(!openingTickets.empty())return 1;
  for(int i=0;i<64;++i)openingRequest("register",std::format("{:032x}",i));
  try{openingRequest("register",token);return 2;}catch(...){}return 0;
 }
 if(test==17){
  if(openingRequest("info",token).find("\"placed\":[]")==std::string::npos)return 1;
  window->isMapped=false;window->m_state=0;applyOpeningRules(&rules, openingRulePhase(&rules, true));if(openingRequest("info",token).find("\"placed\":[]")==std::string::npos)return 2;
  window->isMapped=true;
  auto receipt=openingRequest("info",token);if(receipt.find("\"pid\":100")==std::string::npos||receipt.find("\"stableId\":\"1\"")==std::string::npos)return 3;
  proc(procs,100,200,"/owner");if(openingRequest("info",token).find("\"placed\":[]")==std::string::npos)return 4;
  return 0;
 }
 if(test==18){
  // Pinned mapWindow sets mapped BEFORE static rules and supplies FIRST_MAP.
  if(!window->mapped()||!privateStaticRules(&rules,false)||rules.static_.workspace!="5 silent")return 1;
  privateStaticRecheck(&rules);if(rules.static_.workspace!="5 silent")return 2;
  window->m_state=0;privateStaticRecheck(&rules);if(rules.static_.workspace!="toolkit-recheck")return 3;
  privateStaticRules(&rules,true);if(rules.static_.workspace!="toolkit")return 4;
  return 0;
 }
 if(test==19){
  window->x11=true;window->xpid=100;client.pid=999;proc(procs,999,1,"/xserver");
  applyOpeningRules(&rules,openingRulePhase(&rules));if(rules.static_.workspace!="5 silent")return 1;
  if(openingRequest("info",token).find("\"pid\":100")==std::string::npos)return 2;
  return 0;
 }
 if(test==20){
  window->x11=true;client.pid=100;
  for(int mode=0;mode<4;++mode){
   window->backendValid=true;window->xpid=0;
   if(mode==1){window->xpid=100;window->backendValid=false;}
   if(mode==2){window->xpid=102;proc(procs,102,100,"/owner");}
   if(mode==3)window->xpid=-1;
   applyOpeningRules(&rules,openingRulePhase(&rules));if(rules.static_.workspace!="owner"||rules.activate.calls)return mode+1;
  }return 0;
 }
 if(test==21){
  window->x11=true;window->xpid=100;client.pid=999;proc(procs,999,1,"/xserver");
  Desktop::state.entries.push_back(window);
  auto other=std::make_shared<Window>();other->x11=true;other->xpid=102;other->stable=2;other->surface=std::make_shared<CWLSurfaceResource>(CWLSurfaceResource{&client});
  proc(procs,102,100,"/owner");Desktop::state.entries.push_back(other);
  releaseOpeningOwnerInput(&client,other->surface);if(openingTickets.empty())return 1;
  releaseOpeningOwnerInput(&client,window->surface);if(!openingTickets.empty())return 2;return 0;
 }
 if(test==22){
  applyOpeningRules(&rules,openingRulePhase(&rules));
  Client portal{102,getuid()};proc(procs,102,100,"/portal");
  auto child=std::make_shared<Window>();child->stable=2;child->parent=window;child->surface=std::make_shared<CWLSurfaceResource>(CWLSurfaceResource{&portal});
  rules.m_window=child;rules.static_.workspace="owner";rules.static_.floating=false;rules.static_.center=false;rules.static_.size=Math::SExpressionVec2{"430","320"};
  applyOpeningRules(&rules,openingRulePhase(&rules));
  if(rules.static_.workspace!="5 silent"||rules.static_.floating!=false||rules.static_.center!=false||rules.static_.size->x!="430")return 1;
  window->m_workspace->name="6";child->stable=3;rules.static_.workspace="owner";
  applyOpeningRules(&rules,openingRulePhase(&rules));if(rules.static_.workspace!="owner")return 2;
  window->m_workspace->name="5";child->parent=child;
  applyOpeningRules(&rules,openingRulePhase(&rules));if(rules.static_.workspace!="owner")return 3;
  child->parent=window;child->m_state=0;
  applyOpeningRules(&rules,openingRulePhase(&rules));if(rules.static_.workspace!="owner")return 4;
  child->parent.reset();return 0;
 }
 if(test==23){
  // Even malformed or absent X11 focus must not fall through to shared server credentials.
  window->x11=true;window->xpid=102;client.pid=100;proc(procs,102,100,"/owner");Desktop::state.entries.push_back(window);
  releaseOpeningOwnerInput(&client,{});if(openingTickets.empty())return 1;
  auto unknown=std::make_shared<CWLSurfaceResource>(CWLSurfaceResource{&client});
  releaseOpeningOwnerInput(&client,unknown);if(openingTickets.empty())return 2;return 0;
 }
 if(test==24){
  applyOpeningRules(&rules,openingRulePhase(&rules));
  proc(procs,100,200,group);
  if(openingRequest("info",token).find("\"placed\":[]")==std::string::npos)return 1;
  Client portal{102,getuid()};proc(procs,102,100,"/portal");
  auto child=std::make_shared<Window>();child->stable=2;child->parent=window;child->surface=std::make_shared<CWLSurfaceResource>(CWLSurfaceResource{&portal});
  rules.m_window=child;rules.static_.workspace="owner";
  applyOpeningRules(&rules,openingRulePhase(&rules));if(rules.static_.workspace!="owner")return 2;return 0;
 }
 if(test==25){
  proc(procs,102,100,"/portal");proc(procs,999,1,"/xserver");
  for(int mode=0;mode<4;++mode){
   openingTickets.clear();openingTickets.emplace(token,ticket);Desktop::state.entries.clear();
   window->m_workspace->name="5";rules.m_window=window;
   applyOpeningRules(&rules,openingRulePhase(&rules));
   if(!openingTickets.at(token).primary)return 1;
   Client portal{mode<2?102:999,getuid()};
   auto child=std::make_shared<Window>();child->stable=2;child->parent=window;child->x11=mode>=2;child->xpid=102;
   child->surface=std::make_shared<CWLSurfaceResource>(CWLSurfaceResource{&portal});
   auto sibling=std::make_shared<Window>();sibling->stable=3;sibling->x11=child->x11;sibling->xpid=102;
   sibling->surface=std::make_shared<CWLSurfaceResource>(CWLSurfaceResource{&portal});
   Desktop::state.entries={window,child,sibling};
   if(mode%2)window->m_workspace->name="6";
   releaseOpeningOwnerInput(&portal,sibling->surface);if(openingTickets.empty())return 2+mode*2;
   releaseOpeningOwnerInput(&portal,child->surface);if(!openingTickets.empty())return 3+mode*2;
  }return 0;
 }
 return 99;
}
'''
        cpp = cls.root / "test.cpp"
        cpp.write_text(fixture + pure + identity + ticket + stubs + request + control + placement + wrappers + main)
        cls.binary = cls.root / "test"
        compiled = subprocess.run(["g++", "-std=c++23", "-Wall", "-Wextra", str(cpp), "-o", str(cls.binary)], timeout=30, capture_output=True, text=True)
        if compiled.returncode:
            raise AssertionError(compiled.stderr)

    def case(self, number):
        with tempfile.TemporaryDirectory(dir=self.root) as root:
            subprocess.run([str(self.binary), str(number), root], check=True, timeout=5)

    def test_prepare_rejects_invalid_bounds_and_repreparation(self): self.case(0)
    def test_binding_requires_exact_live_scope_and_process_generation(self): self.case(1)
    def test_replaced_scope_is_not_an_authority(self): self.case(2)
    def test_wrong_scope_and_dead_root_are_not_bound(self): self.case(3)
    def test_protocol_validates_registration_arguments_and_expiration(self): self.case(4)
    def test_only_premap_rules_change_without_focus_or_pointer_api(self): self.case(5)
    def test_owner_unrelated_mapped_paused_and_x11_windows_are_preserved(self): self.case(6)
    def test_ambiguous_refuses_but_expired_bound_ticket_still_places(self): self.case(7)
    def test_children_preserve_geometry_and_unparented_siblings_are_not_claimed(self): self.case(8)
    def test_paused_or_owner_busy_lease_precedes_all_opening_mutations(self): self.case(9)
    def test_admission_exception_never_escapes_compositor_callback(self): self.case(10)

    def test_forgotten_expired_launch_descendant_still_places(self): self.case(11)
    def test_forgotten_ticket_retires_on_replaced_scope(self): self.case(12)
    def test_actual_owner_input_revokes_only_matching_pending_scope(self): self.case(13)
    def test_primary_unmap_retires_even_while_window_object_lives(self): self.case(14)
    def test_handoff_retires_only_exact_primary(self): self.case(15)
    def test_unbound_forget_cancels_and_registration_memory_is_bounded(self): self.case(16)

    def test_placed_receipt_requires_actual_rule_writes_and_current_exact_identity(self): self.case(17)

    def test_real_initial_map_wrappers_reapply_but_later_mapped_checks_do_not(self): self.case(18)
    def test_x11_exact_xres_identity_places_and_receipts(self): self.case(19)
    def test_x11_missing_invalid_wrong_scope_and_shared_server_identity_refuse(self): self.case(20)
    def test_x11_owner_input_is_exact_surface_not_shared_server(self): self.case(21)

    def test_foreign_portal_requires_live_parent_home_workspace_and_initial_phase(self): self.case(22)
    def test_unknown_x11_focus_never_uses_shared_server_credentials(self): self.case(23)

    def test_primary_same_scope_pid_reuse_invalidates_receipt_and_portal_authority(self): self.case(24)

    def test_foreign_child_owner_input_retires_but_same_process_unrelated_sibling_does_not(self): self.case(25)

if __name__ == "__main__": unittest.main()
