"""Compile the production capture UV math and exact-frame scope."""
from pathlib import Path
import subprocess
import tempfile
import unittest


class CaptureUVTests(unittest.TestCase):
    def test_production_copy_and_uv_hooks_keep_exact_scope_through_draw(self):
        source = (Path(__file__).resolve().parents[1] / "experiments/ghost-cursor/plugin/ghostinput.cpp").read_text()
        helper = source.split("// BEGIN capture-uv", 1)[1].split("// END capture-uv", 1)[0]
        def definition(signature):
            start = source.index(signature)
            at = source.index("{", start) + 1
            depth = 1
            while depth:
                depth += (source[at] == "{") - (source[at] == "}")
                at += 1
            return source[start:at]
        fixture = r'''
#include <memory>
using Vector2D=capture_uv::Vec;
struct Surface{};using CWLSurfaceResource=Surface;
template<class T>using SP=std::shared_ptr<T>;
struct Window{SP<Surface>s=std::make_shared<Surface>();bool leased=true,supported=true;auto resource(){return s;}};
using PHLWINDOW=SP<Window>;using PHLMONITOR=SP<int>;
namespace Render {
enum{RPT_EXPORT=1};struct IElementRenderer{};
struct CRenderContext{struct{int projectionType=RPT_EXPORT;Vector2D primarySurfaceUVTopLeft,primarySurfaceUVBottomRight;}m_data;};
}
namespace Screenshare{
enum{SHARE_WINDOW=1,SHARE_MONITOR=2};
struct CScreenshareSession{int m_type=SHARE_WINDOW;std::weak_ptr<Window>m_window;};
struct SessionRef{std::weak_ptr<CScreenshareSession>w;SessionRef(std::shared_ptr<CScreenshareSession>s):w(s){}
 CScreenshareSession* get()const{return w.lock().get();}
 std::shared_ptr<CScreenshareSession> lock()const{std::abort();}
 std::shared_ptr<CScreenshareSession> real()const{return w.lock();}};
struct CScreenshareFrame{SessionRef m_session;};
}
struct Hook{void*m_original;};static Hook* captureCopyHook,*captureUVHook;
static bool leasedWindow(PHLWINDOW w){return w&&w->leased;}
static capture_uv::Plan windowCaptureUV(PHLWINDOW w,SP<Surface>){return w->supported?capture_uv::plan({950,700},{25,25,900,650},{1900,1400},2,0,false,{}):capture_uv::Plan{false};}
'''
        main = r'''
static PHLWINDOW target;
static Render::CRenderContext context;
static Screenshare::CScreenshareFrame* nested=nullptr;
static bool innerWasUncorrected=false,throwFromCopy=false;
static void originalUV(Render::IElementRenderer*,Render::CRenderContext&ctx,PHLWINDOW,SP<Surface>,PHLMONITOR,bool,const Vector2D&,const Vector2D&,bool){ctx.m_data.primarySurfaceUVTopLeft={0,0};ctx.m_data.primarySurfaceUVBottomRight={900./950,650./700};}
static void draw(){applicationCaptureUV(nullptr,context,target,target->s,nullptr,true,{},{},false);}
static void originalCopy(Screenshare::CScreenshareFrame*f){
 auto session=f->m_session.real();draw();
 if(session->m_type==Screenshare::SHARE_MONITOR){innerWasUncorrected=context.m_data.primarySurfaceUVTopLeft.x==0;return;}
 if(nested){copyApplicationFrame(nested);draw();}
 if(throwFromCopy)throw 7;
}
int main(){
 target=std::make_shared<Window>();
 auto session=std::make_shared<Screenshare::CScreenshareSession>();session->m_window=target;
 Screenshare::CScreenshareFrame frame{session};
 auto monitorSession=std::make_shared<Screenshare::CScreenshareSession>();monitorSession->m_type=Screenshare::SHARE_MONITOR;
 Screenshare::CScreenshareFrame monitorFrame{monitorSession};nested=&monitorFrame;
 Hook copy{reinterpret_cast<void*>(originalCopy)},uv{reinterpret_cast<void*>(originalUV)};captureCopyHook=&copy;captureUVHook=&uv;
 draw();if(context.m_data.primarySurfaceUVTopLeft.x!=0)return 1;
 copyApplicationFrame(&frame);
 if(!innerWasUncorrected||std::abs(context.m_data.primarySurfaceUVTopLeft.x-25./950)>1e-10||capture_uv::active)return 2;
 context.m_data.projectionType=0;copyApplicationFrame(&frame);if(context.m_data.primarySurfaceUVTopLeft.x!=0)return 3;
 context.m_data.projectionType=Render::RPT_EXPORT;
 target->supported=false;copyApplicationFrame(&frame);if(context.m_data.primarySurfaceUVTopLeft.x!=0)return 4;
 target->supported=true;target->leased=false;copyApplicationFrame(&frame);if(context.m_data.primarySurfaceUVTopLeft.x!=0)return 5;
 target->leased=true;throwFromCopy=true;try{copyApplicationFrame(&frame);return 6;}catch(int){}
 if(capture_uv::active)return 7;
}
'''
        with tempfile.TemporaryDirectory(prefix="orbit-capture-hook-") as directory:
            root = Path(directory)
            cpp, binary = root / "probe.cpp", root / "probe"
            cpp.write_text("#include <cmath>\n" + helper + fixture + definition("static void copyApplicationFrame(") + definition("static void applicationCaptureUV(") + main)
            subprocess.run(["g++", "-std=c++23", str(cpp), "-o", str(binary)], check=True, timeout=30)
            subprocess.run([str(binary)], check=True, timeout=5)

    def test_client_geometry_fills_export_without_losing_right_or_bottom(self):
        source = (Path(__file__).resolve().parents[1] / "experiments/ghost-cursor/plugin/ghostinput.cpp").read_text()
        if "// BEGIN capture-uv" in source:
            helper = source.split("// BEGIN capture-uv", 1)[1].split("// END capture-uv", 1)[0]
        else:
            # The current compositor starts at texture origin and crops undersize
            # UVs, reproducing GTK shadows displacing and clipping the content.
            helper = """namespace capture_uv {
struct Vec{double x,y;};struct Box{double x,y,w,h;};
struct Plan{bool supported=true,correction=true;Vec top{},bottom{1,1};};
Plan plan(Vec size,Box geometry,Vec,double,int,bool,Box){return {true,true,{0,0},{geometry.w/size.x,geometry.h/size.y}};}
struct Bound{const void*frame;const void*window;const void*surface;Plan uv;};
inline thread_local const Bound*active=nullptr;
struct Scope{const Bound*old;Scope(const Bound*b):old(active){active=b;}Scope(const Bound&b):Scope(&b){}~Scope(){active=old;}};
bool applies(const void*w,const void*s,bool main,bool exporting){return active&&active->window==w&&active->surface==s&&main&&exporting&&active->uv.correction;}
}"""
        main = r'''
int main(){using namespace capture_uv;
 auto uv=plan({950,700},{25,25,900,650},{1900,1400},2,0,false,{});
 auto near=[](double a,double b){return std::abs(a-b)<1e-10;};
 if(!uv.supported||!uv.correction||!near(uv.top.x,25./950)||!near(uv.top.y,25./700)||!near(uv.bottom.x,925./950)||!near(uv.bottom.y,675./700))return 1;
 // Both content edges map to the full declared 1200 by 867 export.
 if(!near((925./950-uv.top.x)/(uv.bottom.x-uv.top.x)*1200,1200)||!near((675./700-uv.top.y)/(uv.bottom.y-uv.top.y)*867,867))return 2;
 auto viewport=plan({950,700},{25,25,900,650},{2400,1800},2,0,true,{100,50,950,700});
 if(!viewport.supported||!near(viewport.top.x,250./2400)||!near(viewport.top.y,150./1800)||!near(viewport.bottom.x,2050./2400)||!near(viewport.bottom.y,1450./1800))return 3;
 if(plan({950,700},{25,25,900,650},{1400,1900},2,1,false,{}).supported)return 4;
 if(plan({950,700},{-1,25,900,650},{1900,1400},2,0,false,{}).supported)return 5;
 if(plan({950,700},{25,25,930,650},{1900,1400},2,0,false,{}).supported)return 6;
 auto plain=plan({900,650},{0,0,900,650},{1800,1300},2,0,false,{});
 if(!plain.supported||plain.correction)return 7;
 auto viewportBad=plan({950,700},{25,25,900,650},{1900,1400},2,0,true,{100,50,950,700});
 if(viewportBad.supported)return 8;
 int frame=1,window=2,surface=3,other=4;
 Bound binding{&frame,&window,&surface,uv};
 if(applies(&window,&surface,true,true))return 9;
 {Scope outer(binding);
  if(!applies(&window,&surface,true,true)||applies(&other,&surface,true,true)||applies(&window,&other,true,true)||applies(&window,&surface,false,true)||applies(&window,&surface,true,false))return 10;
  try{Bound nested{&frame,&other,&surface,uv};Scope inner(nested);throw 1;}catch(int){}
  if(!applies(&window,&surface,true,true))return 11;
  {Scope nonWindow(nullptr);if(applies(&window,&surface,true,true))return 13;}
  if(!applies(&window,&surface,true,true))return 14;
 }
 if(active||applies(&window,&surface,true,true))return 12;
}
'''
        with tempfile.TemporaryDirectory(prefix="orbit-capture-uv-") as directory:
            root = Path(directory)
            cpp, binary = root / "probe.cpp", root / "probe"
            cpp.write_text("#include <cmath>\n" + helper + main)
            subprocess.run(["g++", "-std=c++23", str(cpp), "-o", str(binary)], check=True, timeout=30)
            subprocess.run([str(binary)], check=True, timeout=5)


if __name__ == "__main__":
    unittest.main()
