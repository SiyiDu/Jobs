; Run with z3 -smt2 board-and-parallel-work.smt2.
; All checks look for a violation. Expected: unsat, sat (with witness), then four unsat.
(set-logic ALL)

; board_query.BASE drops five LEFT JOINs for the membership count. Their ON
; conditions cover the primary keys of job_role_family, company_directions,
; owner_submission_undo, job_details and decisions. Aggregated scalar subqueries
; in SELECT also preserve outer multiplicity. For one arbitrary membership row:
(declare-const matches (Array Int Int))
(define-fun optional ((k Int)) Int (ite (= (select matches k) 0) 1 (select matches k)))
(define-fun copies () Int (* (optional 0) (optional 1) (optional 2) (optional 3) (optional 4)))
(push)
(assert (forall ((i Int)) (or (= (select matches i) 0) (= (select matches i) 1))))
(assert (distinct copies 1))
(check-sat)
(pop)
; With one non-unique join the same rewrite would give an incorrect count.
(push)
(assert (= matches (store ((as const (Array Int Int)) 0) 2 2)))
(assert (distinct copies 1))
(check-sat)
(get-value (copies))
(pop)

; fetch_unread builds an empty batch per wave and inserts a key only if
; absent and under capacity. Induction step for an arbitrary observed key.
(declare-const size Int)
(declare-const candidate Int)
(declare-const observed Int)
(declare-const selected (Array Int Bool))
(declare-const previously-counted Int)
(assert (and (<= 0 size) (<= size 4)))
(assert (= previously-counted (ite (select selected observed) 1 0)))
(define-fun insert () Bool (and (< size 4) (not (select selected candidate))))
(define-fun next-size () Int (+ size (ite insert 1 0)))
(define-fun next-count () Int (+ previously-counted (ite (and insert (= candidate observed)) 1 0)))
(push)
(assert (or (> next-size 4) (> next-count 1)))
(check-sat)
(pop)

; For a host's next request, a pause is required when ready > now. Assumes
; the real pause sleeps for at least its requested duration on a monotonic clock.
(declare-const completed Real)
(declare-const gap Real)
(declare-const now Real)
(declare-const start Real)
(define-fun ready () Real (+ completed gap))
(push)
(assert (and (>= gap 0) (>= start now) (=> (< now ready) (>= start (+ now (- ready now))))))
(assert (< (- start completed) gap))
(check-sat)
(pop)

; application-flow places child links at cumulative sibling heights.
; Induction: old links end at or below offset, new nonnegative height extends
; it by exactly that height. This proof is for real coordinates before rounding.
(declare-const prefix Real)
(declare-const previous-end Real)
(declare-const height Real)
(declare-const y Real)
(push)
(assert (and (>= prefix 0) (<= previous-end (+ y prefix)) (>= height 0)))
(assert (or (> previous-end (+ y prefix)) (< (+ y prefix height) (+ y prefix))))
(check-sat)
(pop)

; Establish the sign of the actual scale numerator used for each nonempty
; column. The same positive scale is applied to each application's count.
(declare-const longest Int)
(declare-const column Int)
(define-fun canvas () Int (ite (> (+ (* longest 50) 80) 330) (+ (* longest 50) 80) 330))
(push)
(assert (and (>= column 1) (<= column longest)))
(assert (<= (- canvas 40 (* (- column 1) 42)) 0))
(check-sat)
(pop)
