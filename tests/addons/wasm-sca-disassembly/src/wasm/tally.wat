(module
  (type (;0;) (func (param i32) (result i32)))
  (type (;1;) (func (param i32 i32) (result i32)))
  (import "env" "memory" (memory (;0;) 1))
  (func (;0;) (type 0) (param i32) (result i32)
    local.get 0
    i32.const 32
    i32.eq
    local.get 0
    i32.const 9
    i32.eq
    i32.or
    local.get 0
    i32.const 10
    i32.eq
    local.get 0
    i32.const 13
    i32.eq
    i32.or
    i32.or)
  (func (;1;) (type 1) (param i32 i32) (result i32)
    (local i32 i32 i32 i32)
    local.get 0
    local.get 1
    i32.add
    local.set 2
    block  ;; label = @1
      loop  ;; label = @2
        local.get 0
        local.get 2
        i32.ge_u
        br_if 1 (;@1;)
        local.get 0
        i32.load8_u
        local.set 5
        local.get 5
        call 0
        if  ;; label = @3
          i32.const 0
          local.set 4
        else
          local.get 4
          i32.eqz
          if  ;; label = @4
            local.get 3
            i32.const 1
            i32.add
            local.set 3
            i32.const 1
            local.set 4
          end
        end
        local.get 0
        i32.const 1
        i32.add
        local.set 0
        br 0 (;@2;)
      end
    end
    local.get 3)
  (export "count_words" (func 1)))
